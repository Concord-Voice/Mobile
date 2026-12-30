import Foundation

/// Lifecycle and message events emitted by `ConcordWebSocketManager`.
public enum ConcordWebSocketEvent: Equatable {
  case open(id: String)
  case message(id: String, data: String)
  case error(id: String)
  case close(id: String, code: Int, reason: String)
}

/// Native iOS WebSocket transport backed by `URLSessionWebSocketTask`.
///
/// React Native's built-in iOS WebSocket uses SocketRocket/CFStream, which caps out
/// at TLS 1.2 and fails against TLS 1.3-only servers such as CVNet. `URLSession`
/// negotiates TLS 1.3 natively with zero third-party dependencies while preserving
/// the `Origin` header, close codes (e.g. 1013 overload), and close reasons.
public final class ConcordWebSocketManager: NSObject, URLSessionWebSocketDelegate {
  private static let localHosts: Set<String> = ["localhost", "127.0.0.1"]
  private static let maxMessageBytes = 4 * 1024 * 1024
  private static let maxReasonBytes = 512
  private static let maxCloseFrameReasonBytes = 123

  private final class SocketEntry {
    let id: String
    let task: URLSessionWebSocketTask
    var opened = false
    var closed = false

    init(id: String, task: URLSessionWebSocketTask) {
      self.id = id
      self.task = task
    }
  }

  private let emit: (ConcordWebSocketEvent) -> Void
  private let lock = NSLock()
  private let delegateQueue: OperationQueue
  private var session: URLSession!
  private var entriesById: [String: SocketEntry] = [:]
  private var idByTaskIdentifier: [Int: String] = [:]

  public init(emit: @escaping (ConcordWebSocketEvent) -> Void) {
    self.emit = emit
    let queue = OperationQueue()
    queue.name = "com.concordvoice.websocket"
    queue.maxConcurrentOperationCount = 1
    queue.qualityOfService = .userInitiated
    self.delegateQueue = queue
    super.init()

    let config = URLSessionConfiguration.ephemeral
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.tlsMinimumSupportedProtocolVersion = .TLSv12
    config.waitsForConnectivity = false
    // URLSession treats this as an inactivity limit. The server pings every 54 s, so
    // the 60 s default leaves an idle DM socket almost no margin.
    config.timeoutIntervalForRequest = 120
    self.session = URLSession(configuration: config, delegate: self, delegateQueue: queue)
  }

  /// Validates the target WebSocket URL and Origin header before opening a socket.
  /// Allows `wss://` for all hosts and `ws://` only for loopback dev hosts.
  public static func validatedRequest(urlString: String, origin: String) -> URLRequest? {
    guard !origin.isEmpty,
      origin.utf8.count <= maxReasonBytes,
      !origin.unicodeScalars.contains(where: { $0 == "\r" || $0 == "\n" })
    else {
      return nil
    }
    guard let url = URL(string: urlString),
      let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
      let scheme = components.scheme?.lowercased(),
      let host = components.host?.lowercased(),
      !host.isEmpty,
      components.user == nil,
      components.password == nil
    else {
      return nil
    }
    let allowedScheme = scheme == "wss" || (scheme == "ws" && localHosts.contains(host))
    guard allowedScheme else {
      return nil
    }
    var request = URLRequest(url: url)
    request.setValue(origin, forHTTPHeaderField: "Origin")
    return request
  }

  private static func truncateUTF8(_ value: String, maxBytes: Int) -> Data {
    var result = Data()
    for scalar in value.unicodeScalars {
      let bytes = String(scalar).utf8
      if result.count + bytes.count > maxBytes {
        break
      }
      result.append(contentsOf: bytes)
    }
    return result
  }

  private static func decodeReason(_ data: Data?) -> String {
    guard let data, !data.isEmpty else {
      return ""
    }
    let capped = data.prefix(maxReasonBytes)
    return String(data: capped, encoding: .utf8) ?? ""
  }

  /// URLSession does not know codes 1012-1014. It reports them as 1005 ("no status")
  /// and passes the whole close payload, two code bytes and then the text, as the
  /// reason. A real 1005 has no payload. The app needs 1013 to honour the retry delay.
  static func closeDetails(code: Int, reason: Data?) -> (code: Int, reason: String) {
    guard code == 1005, let reason, reason.count >= 2 else {
      return (code, decodeReason(reason))
    }
    let bytes = Array(reason.prefix(2))
    return (Int(bytes[0]) << 8 | Int(bytes[1]), decodeReason(reason.dropFirst(2)))
  }

  private static func closeCode(for raw: Int) -> URLSessionWebSocketTask.CloseCode {
    if raw == 1000 || (3000...4999).contains(raw),
      let mapped = URLSessionWebSocketTask.CloseCode(rawValue: raw)
    {
      return mapped
    }
    return .normalClosure
  }

  public func connect(id: String, urlString: String, origin: String) {
    guard !id.isEmpty else {
      return
    }
    guard let request = Self.validatedRequest(urlString: urlString, origin: origin) else {
      delegateQueue.addOperation { [emit] in
        emit(.error(id: id))
        emit(.close(id: id, code: 1006, reason: ""))
      }
      return
    }

    let task = session.webSocketTask(with: request)
    task.maximumMessageSize = Self.maxMessageBytes
    let newEntry = SocketEntry(id: id, task: task)

    var replacedTask: URLSessionWebSocketTask?
    lock.lock()
    if let existing = entriesById.removeValue(forKey: id) {
      existing.closed = true
      idByTaskIdentifier.removeValue(forKey: existing.task.taskIdentifier)
      replacedTask = existing.task
    }
    entriesById[id] = newEntry
    idByTaskIdentifier[task.taskIdentifier] = id
    lock.unlock()

    replacedTask?.cancel(with: .normalClosure, reason: nil)
    task.resume()
  }

  public func send(id: String, text: String) {
    lock.lock()
    let task: URLSessionWebSocketTask?
    if let entry = entriesById[id], !entry.closed, entry.opened {
      task = entry.task
    } else {
      task = nil
    }
    lock.unlock()

    guard let task else {
      return
    }
    task.send(.string(text)) { error in
      if error != nil {
        task.cancel(with: .abnormalClosure, reason: nil)
      }
    }
  }

  public func close(id: String, code: Int = 1000, reason: String = "") {
    lock.lock()
    let removed = entriesById.removeValue(forKey: id)
    if let removed {
      removed.closed = true
      idByTaskIdentifier.removeValue(forKey: removed.task.taskIdentifier)
    }
    lock.unlock()

    guard let removed else {
      return
    }
    // Before the upgrade there is no socket to send a close frame on: drop the handshake.
    guard removed.opened else {
      removed.task.cancel()
      return
    }
    let reasonData = Self.truncateUTF8(reason, maxBytes: Self.maxCloseFrameReasonBytes)
    removed.task.cancel(
      with: Self.closeCode(for: code),
      reason: reasonData.isEmpty ? nil : reasonData
    )
  }

  public func invalidate() {
    lock.lock()
    let entries = Array(entriesById.values)
    for entry in entries {
      entry.closed = true
    }
    entriesById.removeAll()
    idByTaskIdentifier.removeAll()
    lock.unlock()

    for entry in entries {
      entry.task.cancel(with: .goingAway, reason: nil)
    }
    session.invalidateAndCancel()
  }

  private func receiveNext(id: String, task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      guard let self else {
        return
      }
      self.lock.lock()
      let stillActive =
        self.entriesById[id]?.task === task && !(self.entriesById[id]?.closed ?? true)
      self.lock.unlock()
      guard stillActive else {
        return
      }

      switch result {
      case .success(.string(let text)):
        self.emit(.message(id: id, data: text))
        self.receiveNext(id: id, task: task)
      case .success(.data):
        self.receiveNext(id: id, task: task)
      case .success:
        self.receiveNext(id: id, task: task)
      case .failure(let error):
        // Stop recursing and let didCloseWith / didCompleteWithError emit the
        // authoritative close code and reason (e.g. 1013 retry_after_ms=...).
        // An oversized message is the one failure that may leave the task open.
        let failure = error as NSError
        if failure.domain == NSPOSIXErrorDomain, failure.code == Int(EMSGSIZE) {
          task.cancel(with: .messageTooBig, reason: nil)
        }
      }
    }
  }

  public func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    // Never follow HTTP redirects for single-use ws-ticket URLs.
    completionHandler(nil)
  }

  public func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    lock.lock()
    guard let id = idByTaskIdentifier[webSocketTask.taskIdentifier],
      let entry = entriesById[id],
      entry.task === webSocketTask,
      !entry.closed
    else {
      lock.unlock()
      // Closed or replaced during the handshake: nothing owns this socket any more.
      webSocketTask.cancel()
      return
    }
    entry.opened = true
    lock.unlock()

    emit(.open(id: id))
    receiveNext(id: id, task: webSocketTask)
  }

  public func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
    reason: Data?
  ) {
    lock.lock()
    guard let id = idByTaskIdentifier.removeValue(forKey: webSocketTask.taskIdentifier),
      let entry = entriesById[id],
      entry.task === webSocketTask,
      !entry.closed
    else {
      lock.unlock()
      return
    }
    entry.closed = true
    entriesById.removeValue(forKey: id)
    lock.unlock()

    let close = Self.closeDetails(code: closeCode.rawValue, reason: reason)
    emit(.close(id: id, code: close.code, reason: close.reason))
  }

  public func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didCompleteWithError error: Error?
  ) {
    lock.lock()
    guard let id = idByTaskIdentifier.removeValue(forKey: task.taskIdentifier) else {
      lock.unlock()
      return
    }
    var shouldEmit = false
    if let entry = entriesById[id], entry.task === task {
      entriesById.removeValue(forKey: id)
      if !entry.closed {
        entry.closed = true
        shouldEmit = true
      }
    }
    lock.unlock()

    guard shouldEmit else {
      return
    }
    if error != nil {
      emit(.error(id: id))
    }
    emit(.close(id: id, code: 1006, reason: ""))
  }
}
