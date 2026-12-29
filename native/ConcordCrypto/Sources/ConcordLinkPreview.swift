import CoreGraphics
import Foundation
import ImageIO

public enum ConcordEgressTier: Equatable {
  case tier1(String)
  case tier2(String)
  case publicAddress
  case invalid
}

public struct ConcordImageBackdropSample: Equatable {
  public let hasTransparency: Bool
  public let hasOpaquePixels: Bool
  public let r: Int
  public let g: Int
  public let b: Int

  public func toDictionary() -> [String: Any] {
    return [
      "hasTransparency": hasTransparency,
      "hasOpaquePixels": hasOpaquePixels,
      "r": r,
      "g": g,
      "b": b,
    ]
  }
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

private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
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
      if matchPrefix(v4, [198, 18, 0, 0], bits: 15) { return .tier1("reserved") }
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
      if matchPrefix(v6, [0x01, 0x00] + Array(repeating: 0, count: 14), bits: 64) {
        return .tier1("reserved")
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
      if matchPrefix(v6, [0x00, 0x64, 0xFF, 0x9B] + Array(repeating: 0, count: 12), bits: 96) {
        return .tier1("reserved")
      }
      if matchPrefix(v6, [0x00, 0x64, 0xFF, 0x9B, 0x00, 0x01] + Array(repeating: 0, count: 10), bits: 48) {
        return .tier1("reserved")
      }
      if v6.prefix(15).allSatisfy({ $0 == 0 }) && v6[15] == 1 {
        return .tier2("loopback")
      }
      if (v6[0] & 0xFE) == 0xFC { return .tier2("ula") }
      return .publicAddress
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

public enum ConcordImageBackdropAnalyzer {
  private static let allowedDataMime = Set([
    "image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif",
  ])
  private static let maxBytes = 2 * 1024 * 1024
  private static let sampleSize = 32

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

  public static func sampleImageData(_ data: Data) -> ConcordImageBackdropSample? {
    guard !data.isEmpty, data.count <= maxBytes else { return nil }
    guard
      let source = CGImageSourceCreateWithData(data as CFData, nil),
      let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else {
      return nil
    }
    var pixels = [UInt8](repeating: 0, count: sampleSize * sampleSize * 4)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
    guard
      let ctx = CGContext(
        data: &pixels,
        width: sampleSize,
        height: sampleSize,
        bitsPerComponent: 8,
        bytesPerRow: sampleSize * 4,
        space: colorSpace,
        bitmapInfo: bitmapInfo
      )
    else {
      return nil
    }
    ctx.clear(CGRect(x: 0, y: 0, width: sampleSize, height: sampleSize))
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: sampleSize, height: sampleSize))

    var hasTransparency = false
    var sumR = 0
    var sumG = 0
    var sumB = 0
    var sumA = 0
    for i in stride(from: 0, to: pixels.count, by: 4) {
      let a = Int(pixels[i + 3])
      if a < 245 {
        hasTransparency = true
      }
      if a > 16 {
        // premultipliedLast: RGB are already weighted by alpha / 255.
        sumR += Int(pixels[i])
        sumG += Int(pixels[i + 1])
        sumB += Int(pixels[i + 2])
        sumA += a
      }
    }
    if !hasTransparency || sumA == 0 {
      return ConcordImageBackdropSample(
        hasTransparency: hasTransparency,
        hasOpaquePixels: sumA > 0,
        r: 0,
        g: 0,
        b: 0
      )
    }
    return ConcordImageBackdropSample(
      hasTransparency: true,
      hasOpaquePixels: true,
      r: min(255, max(0, Int((Double(sumR) * 255.0 / Double(sumA)).rounded()))),
      g: min(255, max(0, Int((Double(sumG) * 255.0 / Double(sumA)).rounded()))),
      b: min(255, max(0, Int((Double(sumB) * 255.0 / Double(sumA)).rounded())))
    )
  }

  public static func analyze(
    uri: String,
    headers: [String: String]
  ) -> ConcordImageBackdropSample? {
    if uri.hasPrefix("data:") {
      guard let data = decodeDataUri(uri) else { return nil }
      return sampleImageData(data)
    }
    guard let url = URL(string: uri), url.scheme?.lowercased() == "https", url.host != nil else {
      return nil
    }
    guard let data = ConcordHttpFetcher.fetchBoundedBytes(
      url: url,
      headers: headers,
      maxBytes: maxBytes,
      timeoutSeconds: 5.0
    )?.body else {
      return nil
    }
    return sampleImageData(data)
  }
}

public enum ConcordHttpFetcher {
  public static func fetchBoundedBytes(
    url: URL,
    headers: [String: String],
    maxBytes: Int,
    timeoutSeconds: TimeInterval
  ) -> (status: Int, location: String?, contentType: String, body: Data, truncated: Bool)? {
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.httpCookieAcceptPolicy = .never
    config.urlCache = nil
    config.timeoutIntervalForRequest = timeoutSeconds
    config.timeoutIntervalForResource = timeoutSeconds + 2.0
    let delegate = NoRedirectSessionDelegate()
    let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }

    var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: timeoutSeconds)
    req.httpMethod = "GET"
    for (k, v) in headers {
      if !k.isEmpty && !v.unicodeScalars.contains(where: { $0 == "\r" || $0 == "\n" }) {
        req.setValue(v, forHTTPHeaderField: k)
      }
    }

    let sem = DispatchSemaphore(value: 0)
    var out: (Int, String?, String, Data, Bool)?
    let task = session.dataTask(with: req) { data, response, error in
      defer { sem.signal() }
      guard error == nil, let http = response as? HTTPURLResponse else { return }
      let raw = data ?? Data()
      let truncated = raw.count > maxBytes
      let body = truncated ? raw.prefix(maxBytes) : raw
      let location = http.value(forHTTPHeaderField: "Location")
      let contentType = http.value(forHTTPHeaderField: "Content-Type") ?? ""
      out = (http.statusCode, location, contentType, Data(body), truncated)
    }
    task.resume()
    if sem.wait(timeout: .now() + timeoutSeconds + 3.0) == .timedOut {
      task.cancel()
      return nil
    }
    return out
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
    _ = try ConcordEgressPolicy.resolveAndVerifyPublicAddresses(host: host)

    let capped = max(1, min(maxBytes, 12 * 1024 * 1024))
    guard let resp = fetchBoundedBytes(
      url: url,
      headers: headers,
      maxBytes: capped,
      timeoutSeconds: 5.0
    ) else {
      throw ConcordLinkPreviewError.networkError
    }
    return ConcordLinkPreviewHopResult(
      status: resp.status,
      location: resp.location,
      contentType: resp.contentType,
      bodyBase64: resp.body.base64EncodedString(),
      truncated: resp.truncated
    )
  }
}
