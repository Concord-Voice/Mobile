import CoreGraphics
import Foundation
import ImageIO

public enum ConcordEgressTier: Equatable {
  case tier1(String)
  case tier2(String)
  case publicAddress
  case invalid
}

public struct ConcordLinkPreviewHopResult {
  public let status: Int
  public let location: String?
  public let contentType: String
  public let bodyBase64: String
  public let truncated: Bool

  public func toDictionary() -> [String: Any] {
    return [
      "status": status,
      "location": location as Any,
      "contentType": contentType,
      "bodyBase64": bodyBase64,
      "truncated": truncated,
    ]
  }
}

public enum ConcordLinkPreviewError: Error {
  case invalidUrl
  case unsupportedScheme
  case blockedAddress
  case timeout
  case networkError
  case invalidImage
}

/// Refuses redirects and stops the transfer at `maxBytes`, so a large body never fills memory.
private final class BoundedFetchDelegate: NSObject, URLSessionDataDelegate {
  let maxBytes: Int
  let done = DispatchSemaphore(value: 0)
  private(set) var response: HTTPURLResponse?
  private(set) var body = Data()
  private(set) var truncated = false
  private(set) var failure: Error?

  init(maxBytes: Int) {
    self.maxBytes = maxBytes
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    self.response = response as? HTTPURLResponse
    completionHandler(self.response == nil ? .cancel : .allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard !truncated else { return }
    let room = maxBytes - body.count
    body.append(data.prefix(room))
    if data.count > room {
      truncated = true
      dataTask.cancel()
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    failure = truncated ? nil : error
    done.signal()
  }
}

public enum ConcordEgressPolicy {
  private static func parseIPv4(_ address: String) -> [UInt8]? {
    var addr = in_addr()
    guard address.withCString({ inet_pton(AF_INET, $0, &addr) }) == 1 else {
      return nil
    }
    let bytes = withUnsafeBytes(of: &addr.s_addr) { Array($0) }
    return bytes.count == 4 ? bytes : nil
  }

  private static func parseIPv6(_ address: String) -> [UInt8]? {
    var addr = in6_addr()
    guard address.withCString({ inet_pton(AF_INET6, $0, &addr) }) == 1 else {
      return nil
    }
    let bytes = withUnsafeBytes(of: &addr) { Array($0) }
    return bytes.count == 16 ? bytes : nil
  }

  private static func matchPrefix(_ bytes: [UInt8], _ prefix: [UInt8], bits: Int) -> Bool {
    let fullBytes = bits / 8
    let remBits = bits % 8
    for i in 0..<fullBytes where bytes[i] != prefix[i] {
      return false
    }
    if remBits > 0 {
      let mask = UInt8(truncatingIfNeeded: 0xFF << (8 - remBits))
      if (bytes[fullBytes] & mask) != (prefix[fullBytes] & mask) {
        return false
      }
    }
    return true
  }

  public static func classifyAddress(_ raw: String) -> ConcordEgressTier {
    let bare = raw.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    guard !bare.isEmpty else { return .invalid }

    if let v4 = parseIPv4(bare) {
      if matchPrefix(v4, [169, 254, 0, 0], bits: 16) { return .tier1("metadata_link_local") }
      if matchPrefix(v4, [0, 0, 0, 0], bits: 8) { return .tier1("unspecified") }
      if matchPrefix(v4, [224, 0, 0, 0], bits: 4) { return .tier1("multicast") }
      if matchPrefix(v4, [255, 255, 255, 255], bits: 32) { return .tier1("broadcast") }
      if matchPrefix(v4, [192, 0, 0, 0], bits: 24) { return .tier1("reserved") }
      if matchPrefix(v4, [192, 0, 2, 0], bits: 24) { return .tier1("reserved") }
      if matchPrefix(v4, [192, 88, 99, 0], bits: 24) { return .tier1("reserved") }
      if matchPrefix(v4, [198, 18, 0, 0], bits: 15) { return .tier1("reserved") }
      if matchPrefix(v4, [198, 51, 100, 0], bits: 24) { return .tier1("reserved") }
      if matchPrefix(v4, [203, 0, 113, 0], bits: 24) { return .tier1("reserved") }
      if matchPrefix(v4, [240, 0, 0, 0], bits: 4) { return .tier1("reserved") }
      if matchPrefix(v4, [127, 0, 0, 0], bits: 8) { return .tier2("loopback") }
      if matchPrefix(v4, [10, 0, 0, 0], bits: 8) { return .tier2("private") }
      if matchPrefix(v4, [172, 16, 0, 0], bits: 12) { return .tier2("private") }
      if matchPrefix(v4, [192, 168, 0, 0], bits: 16) { return .tier2("private") }
      if matchPrefix(v4, [100, 64, 0, 0], bits: 10) { return .tier2("cgnat") }
      return .publicAddress
    }

    if let v6 = parseIPv6(bare) {
      // Unwrap IPv4-mapped IPv6 (::ffff:a.b.c.d)
      if matchPrefix(v6, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, 0, 0, 0, 0], bits: 96) {
        let embedded = "\(v6[12]).\(v6[13]).\(v6[14]).\(v6[15])"
        return classifyAddress(embedded)
      }
      if matchPrefix(v6, [0xFE, 0x80] + Array(repeating: 0, count: 14), bits: 10) {
        return .tier1("metadata_link_local")
      }
      if v6.allSatisfy({ $0 == 0 }) { return .tier1("unspecified") }
      if v6[0] == 0xFF { return .tier1("multicast") }
      if matchPrefix(v6, [0xFE, 0xC0] + Array(repeating: 0, count: 14), bits: 10) {
        return .tier1("deprecated_site_local")
      }
      if matchPrefix(v6, [0x20, 0x01, 0x0D, 0xB8] + Array(repeating: 0, count: 12), bits: 32) {
        return .tier1("reserved")
      }
      if matchPrefix(v6, [0x3F, 0xFF] + Array(repeating: 0, count: 14), bits: 20) {
        return .tier1("reserved")
      }
      if matchPrefix(v6, [0x20, 0x02] + Array(repeating: 0, count: 14), bits: 16) {
        return .tier1("reserved")
      }
      // IPv6-only mobile networks reach IPv4 hosts through this NAT64 prefix, so judge the
      // IPv4 address inside it.
      if matchPrefix(v6, [0x00, 0x64, 0xFF, 0x9B] + Array(repeating: 0, count: 12), bits: 96) {
        return classifyAddress("\(v6[12]).\(v6[13]).\(v6[14]).\(v6[15])")
      }
      if v6.prefix(15).allSatisfy({ $0 == 0 }) && v6[15] == 1 {
        return .tier2("loopback")
      }
      if (v6[0] & 0xFE) == 0xFC { return .tier2("ula") }
      if matchPrefix(v6, [0x20, 0x01] + Array(repeating: 0, count: 14), bits: 23) {
        return .tier1("reserved")
      }
      // Everything routable is in 2000::/3.
      return (v6[0] & 0xE0) == 0x20 ? .publicAddress : .tier1("reserved")
    }

    return .invalid
  }

  public static func isIpLiteralHost(_ hostname: String) -> Bool {
    if hostname.isEmpty { return false }
    if hostname.hasPrefix("[") && hostname.hasSuffix("]") { return true }
    if hostname.contains(":") { return true }
    let bare = hostname.hasSuffix(".") ? String(hostname.dropLast()) : hostname
    if bare.range(of: #"^\d{1,3}(?:\.\d{1,3}){3}$"#, options: .regularExpression) != nil {
      return true
    }
    if bare.range(of: #"^(?:0x[0-9a-fA-F]+|0[0-7]+|\d+)$"#, options: .regularExpression) != nil {
      return true
    }
    return false
  }

  public static func resolveAndVerifyPublicAddresses(host: String) throws -> [String] {
    var hints = addrinfo()
    hints.ai_socktype = SOCK_STREAM
    var res: UnsafeMutablePointer<addrinfo>?
    let status = getaddrinfo(host, "443", &hints, &res)
    guard status == 0, let first = res else {
      throw ConcordLinkPreviewError.networkError
    }
    defer { freeaddrinfo(res) }

    var resolved: [String] = []
    var ptr: UnsafeMutablePointer<addrinfo>? = first
    while let current = ptr {
      defer { ptr = current.pointee.ai_next }
      guard let addr = current.pointee.ai_addr else { continue }
      var hostBuf = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      let ok = getnameinfo(
        addr,
        current.pointee.ai_addrlen,
        &hostBuf,
        socklen_t(hostBuf.count),
        nil,
        0,
        NI_NUMERICHOST
      )
      guard ok == 0 else { continue }
      let ip = String(cString: hostBuf)
      guard classifyAddress(ip) == .publicAddress else {
        throw ConcordLinkPreviewError.blockedAddress
      }
      resolved.append(ip)
    }

    guard !resolved.isEmpty else {
      throw ConcordLinkPreviewError.blockedAddress
    }
    return resolved
  }
}

public enum ConcordImagePixelSampler {
  private static let allowedDataMime = Set([
    "image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif",
  ])
  private static let maxBytes = 2 * 1024 * 1024
  /// Larger images are refused, both for sampling and as preview thumbnails.
  private static let maxPixels = 4096 * 4096
  static let sampleSize = 32

  public static func decodeDataUri(_ uri: String) -> Data? {
    guard uri.hasPrefix("data:"), let comma = uri.firstIndex(of: ",") else {
      return nil
    }
    let meta = String(uri[uri.index(uri.startIndex, offsetBy: 5)..<comma]).lowercased()
    guard meta.hasSuffix(";base64") else { return nil }
    let mime = String(meta.dropLast(";base64".count)).trimmingCharacters(in: .whitespaces)
    guard allowedDataMime.contains(mime) else { return nil }
    let payload = String(uri[uri.index(after: comma)...])
    // Guard memory before base64 decoding.
    guard payload.utf8.count <= (maxBytes * 4) / 3 + 16 else { return nil }
    guard let data = Data(base64Encoded: payload), data.count <= maxBytes else {
      return nil
    }
    return data
  }

  /// A 32x32 downscale as straight (not premultiplied) RGBA bytes, row by row.
  public static func sampleImageData(_ data: Data) -> Data? {
    guard !data.isEmpty, data.count <= maxBytes else { return nil }
    guard
      let source = CGImageSourceCreateWithData(data as CFData, nil),
      let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = props[kCGImagePropertyPixelWidth] as? Int,
      let height = props[kCGImagePropertyPixelHeight] as? Int,
      width > 0, height > 0, width <= maxPixels / height,
      let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceThumbnailMaxPixelSize: sampleSize * 4,
      ] as CFDictionary)
    else {
      return nil
    }
    var pixels = [UInt8](repeating: 0, count: sampleSize * sampleSize * 4)
    let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
      guard
        let ctx = CGContext(
          data: buffer.baseAddress,
          width: sampleSize,
          height: sampleSize,
          bitsPerComponent: 8,
          bytesPerRow: sampleSize * 4,
          space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
      else {
        return false
      }
      ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: sampleSize, height: sampleSize))
      return true
    }
    guard drawn else { return nil }
    for i in stride(from: 0, to: pixels.count, by: 4) {
      let alpha = Int(pixels[i + 3])
      guard alpha > 0, alpha < 255 else { continue }
      for channel in i..<(i + 3) {
        pixels[channel] = UInt8(min(255, (Int(pixels[channel]) * 255 + alpha / 2) / alpha))
      }
    }
    return Data(pixels)
  }

  public static func sample(
    uri: String,
    headers: [String: String]
  ) -> Data? {
    if uri.hasPrefix("data:") {
      guard let data = decodeDataUri(uri) else { return nil }
      return sampleImageData(data)
    }
    guard let url = URL(string: uri), url.scheme?.lowercased() == "https", url.host != nil else {
      return nil
    }
    guard
      let resp = try? ConcordHttpFetcher.fetchBoundedBytes(
        url: url,
        headers: headers,
        maxBytes: maxBytes,
        timeoutSeconds: 5.0
      ),
      (200..<300).contains(resp.status), !resp.truncated
    else {
      return nil
    }
    return sampleImageData(resp.body)
  }
}

public enum ConcordHttpFetcher {
  public static func fetchBoundedBytes(
    url: URL,
    headers: [String: String],
    maxBytes: Int,
    timeoutSeconds: TimeInterval
  ) throws -> (status: Int, location: String?, contentType: String, body: Data, truncated: Bool) {
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.httpCookieAcceptPolicy = .never
    config.urlCache = nil
    config.timeoutIntervalForRequest = timeoutSeconds
    config.timeoutIntervalForResource = timeoutSeconds + 2.0
    let delegate = BoundedFetchDelegate(maxBytes: maxBytes)
    let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }

    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: timeoutSeconds)
    req.httpMethod = "GET"
    for (k, v) in headers {
      if !k.isEmpty && !v.unicodeScalars.contains(where: { $0 == "\r" || $0 == "\n" }) {
        req.setValue(v, forHTTPHeaderField: k)
      }
    }

    let task = session.dataTask(with: req)
    task.resume()
    if delegate.done.wait(timeout: .now() + timeoutSeconds + 3.0) == .timedOut {
      task.cancel()
      throw ConcordLinkPreviewError.timeout
    }
    if (delegate.failure as? URLError)?.code == .timedOut {
      throw ConcordLinkPreviewError.timeout
    }
    guard delegate.failure == nil, let http = delegate.response else {
      throw ConcordLinkPreviewError.networkError
    }
    return (
      http.statusCode,
      http.value(forHTTPHeaderField: "Location"),
      http.value(forHTTPHeaderField: "Content-Type") ?? "",
      delegate.body,
      delegate.truncated
    )
  }

  public static func fetchLinkPreviewHop(
    rawUrl: String,
    headers: [String: String],
    maxBytes: Int
  ) throws -> ConcordLinkPreviewHopResult {
    guard !rawUrl.isEmpty, rawUrl.count <= 2048, let url = URL(string: rawUrl) else {
      throw ConcordLinkPreviewError.invalidUrl
    }
    guard url.scheme?.lowercased() == "https" else {
      throw ConcordLinkPreviewError.unsupportedScheme
    }
    if url.user != nil || url.password != nil {
      throw ConcordLinkPreviewError.invalidUrl
    }
    if let port = url.port, port != 443 {
      throw ConcordLinkPreviewError.unsupportedScheme
    }
    guard let host = url.host, !host.isEmpty else {
      throw ConcordLinkPreviewError.invalidUrl
    }
    if ConcordEgressPolicy.isIpLiteralHost(host) {
      throw ConcordLinkPreviewError.blockedAddress
    }
    // URLSession resolves the name again. A changed answer can still get a TLS hello to a
    // private address, but it has to present a certificate for this public name before the
    // request is sent.
    _ = try ConcordEgressPolicy.resolveAndVerifyPublicAddresses(host: host)

    let capped = max(1, min(maxBytes, 12 * 1024 * 1024))
    let resp = try fetchBoundedBytes(
      url: url,
      headers: headers,
      maxBytes: capped,
      timeoutSeconds: 5.0
    )
    return ConcordLinkPreviewHopResult(
      status: resp.status,
      location: resp.location,
      contentType: resp.contentType,
      bodyBase64: resp.body.base64EncodedString(),
      truncated: resp.truncated
    )
  }
}
