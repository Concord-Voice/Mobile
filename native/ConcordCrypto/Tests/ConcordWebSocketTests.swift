import CryptoKit
import Foundation
import Network
import XCTest

@testable import ConcordCrypto

final class ConcordWebSocketTests: XCTestCase {
  func testValidatedRequestAcceptsWssAndSetsOriginHeader() {
    let request = ConcordWebSocketManager.validatedRequest(
      urlString: "wss://api.concordvoice.chat/api/v1/ws?ticket=abc&voice_roster_v2=1",
      origin: "app://concord-mobile"
    )
    XCTAssertNotNil(request)
    XCTAssertEqual(request?.url?.scheme, "wss")
    XCTAssertEqual(request?.url?.host, "api.concordvoice.chat")
    XCTAssertEqual(request?.value(forHTTPHeaderField: "Origin"), "app://concord-mobile")
  }

  func testValidatedRequestAcceptsPlainWsOnLoopbackOnly() {
    let localhostReq = ConcordWebSocketManager.validatedRequest(
      urlString: "ws://localhost:8080/api/v1/ws?ticket=dev",
      origin: "app://concord-mobile"
    )
    XCTAssertNotNil(localhostReq)

    let loopbackReq = ConcordWebSocketManager.validatedRequest(
      urlString: "ws://127.0.0.1:8080/api/v1/ws?ticket=dev",
      origin: "app://concord-mobile"
    )
    XCTAssertNotNil(loopbackReq)

    let remotePlain = ConcordWebSocketManager.validatedRequest(
      urlString: "ws://api.concordvoice.chat/api/v1/ws?ticket=prod",
      origin: "app://concord-mobile"
    )
    XCTAssertNil(remotePlain)
  }

  func testValidatedRequestRejectsLoopbackLookalikesAndUserInfo() {
    for url in [
      "ws://localhost@evil.test/ws",
      "ws://localhost.evil.test/ws",
      "ws://user@localhost:8080/ws",
      "wss://user@api.concordvoice.chat/ws",
    ] {
      XCTAssertNil(
        ConcordWebSocketManager.validatedRequest(urlString: url, origin: "app://concord-mobile"),
        url
      )
    }
  }

  func testValidatedRequestRejectsInvalidSchemesAndOriginInjection() {
    XCTAssertNil(
      ConcordWebSocketManager.validatedRequest(
        urlString: "https://api.concordvoice.chat/api/v1/ws",
        origin: "app://concord-mobile"
      )
    )
    XCTAssertNil(
      ConcordWebSocketManager.validatedRequest(
        urlString: "http://localhost:8080/ws",
        origin: "app://concord-mobile"
      )
    )
    XCTAssertNil(
      ConcordWebSocketManager.validatedRequest(
        urlString: "file:///etc/passwd",
        origin: "app://concord-mobile"
      )
    )
    XCTAssertNil(
      ConcordWebSocketManager.validatedRequest(
        urlString: "wss://api.concordvoice.chat/ws",
        origin: ""
      )
    )
    XCTAssertNil(
      ConcordWebSocketManager.validatedRequest(
        urlString: "wss://api.concordvoice.chat/ws",
        origin: "app://concord-mobile\r\nX-Injected: 1"
      )
    )
  }

  func testManagerEmitsErrorAndAbnormalCloseOnceForInvalidUrl() {
    let expectation = expectation(description: "invalid url emits error then close 1006")
    var events: [ConcordWebSocketEvent] = []
    let lock = NSLock()
    let manager = ConcordWebSocketManager { event in
      lock.lock()
      events.append(event)
      let count = events.count
      lock.unlock()
      if count == 2 {
        expectation.fulfill()
      }
    }
    defer { manager.invalidate() }

    manager.connect(
      id: "sock-1",
      urlString: "ws://example.com/api/v1/ws",
      origin: "app://concord-mobile"
    )
    wait(for: [expectation], timeout: 2.0)

    XCTAssertEqual(
      events,
      [
        .error(id: "sock-1"),
        .close(id: "sock-1", code: 1006, reason: ""),
      ]
    )
  }

  func testSendAndCloseAreSafeBeforeOpenAndIdempotent() {
    let manager = ConcordWebSocketManager { _ in }
    manager.send(id: "missing", text: "{}")
    manager.close(id: "missing", code: 1000, reason: "bye")
    manager.close(id: "missing", code: 1000, reason: "bye")
    manager.invalidate()
  }

  func testCloseDetailsRecoverCodesThatURLSessionReportsAs1005() {
    let payload = Data([0x03, 0xF5]) + Data("retry_after_ms=5000".utf8)
    let overload = ConcordWebSocketManager.closeDetails(code: 1005, reason: payload)
    XCTAssertEqual(overload.code, 1013)
    XCTAssertEqual(overload.reason, "retry_after_ms=5000")

    let empty = ConcordWebSocketManager.closeDetails(code: 1005, reason: nil)
    XCTAssertEqual(empty.code, 1005)
    XCTAssertEqual(empty.reason, "")

    let known = ConcordWebSocketManager.closeDetails(code: 1011, reason: Data("oops".utf8))
    XCTAssertEqual(known.code, 1011)
    XCTAssertEqual(known.reason, "oops")
  }

  func testDeliversMessagesAndPreservesOverloadCloseCodeAndReason() throws {
    let server = try LoopbackWebSocketServer()
    defer { server.stop() }
    let port = try server.start()
    let closed = expectation(description: "server close reaches the client")
    let recorder = EventRecorder()
    var manager: ConcordWebSocketManager!
    manager = ConcordWebSocketManager { event in
      recorder.append(event)
      if case .message(let id, _) = event {
        manager.send(id: id, text: "close me")
      }
      if case .close = event {
        closed.fulfill()
      }
    }
    defer { manager.invalidate() }

    manager.connect(
      id: "live",
      urlString: "ws://127.0.0.1:\(port)/ws",
      origin: "app://concord-mobile"
    )
    wait(for: [closed], timeout: 10.0)

    XCTAssertEqual(
      recorder.events,
      [
        .open(id: "live"),
        .message(id: "live", data: "hello"),
        .close(id: "live", code: 1013, reason: "retry_after_ms=5000"),
      ]
    )
  }

  func testLocalCloseEmitsNothingFurther() throws {
    let server = try LoopbackWebSocketServer()
    defer { server.stop() }
    let port = try server.start()
    let received = expectation(description: "first message arrives")
    let silent = expectation(description: "no event after a local close")
    silent.isInverted = true
    let recorder = EventRecorder()
    let manager = ConcordWebSocketManager { event in
      recorder.append(event)
      if case .message = event {
        received.fulfill()
      } else if case .open = event {
        return
      } else {
        silent.fulfill()
      }
    }
    defer { manager.invalidate() }

    manager.connect(
      id: "live",
      urlString: "ws://127.0.0.1:\(port)/ws",
      origin: "app://concord-mobile"
    )
    wait(for: [received], timeout: 10.0)
    manager.close(id: "live")
    wait(for: [silent], timeout: 1.0)
    XCTAssertEqual(
      recorder.events,
      [.open(id: "live"), .message(id: "live", data: "hello")]
    )
  }
}

private final class EventRecorder {
  private let lock = NSLock()
  private var recorded: [ConcordWebSocketEvent] = []

  var events: [ConcordWebSocketEvent] {
    lock.lock()
    defer { lock.unlock() }
    return recorded
  }

  func append(_ event: ConcordWebSocketEvent) {
    lock.lock()
    recorded.append(event)
    lock.unlock()
  }
}

/// Accepts one socket, sends "hello", and answers the first client frame with
/// close 1013 "retry_after_ms=5000", the control plane's overload close.
/// Raw frames, because Network.framework's own WebSocket server has no 1013.
private final class LoopbackWebSocketServer {
  private let listener: NWListener
  private let queue = DispatchQueue(label: "com.concordvoice.websocket-tests")
  private var connection: NWConnection?

  init() throws {
    let parameters = NWParameters.tcp
    parameters.requiredInterfaceType = .loopback
    listener = try NWListener(using: parameters)
  }

  func start() throws -> UInt16 {
    let ready = DispatchSemaphore(value: 0)
    listener.stateUpdateHandler = { state in
      switch state {
      case .ready, .failed:
        ready.signal()
      default:
        break
      }
    }
    listener.newConnectionHandler = { [weak self] connection in
      guard let self else {
        return
      }
      self.connection = connection
      connection.start(queue: self.queue)
      self.readHandshake(connection, buffer: Data())
    }
    listener.start(queue: queue)
    _ = ready.wait(timeout: .now() + 5)
    return try XCTUnwrap(listener.port?.rawValue)
  }

  func stop() {
    connection?.cancel()
    listener.cancel()
  }

  private func readHandshake(_ connection: NWConnection, buffer: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) {
      [weak self] data, _, _, _ in
      guard let self, let data else {
        return
      }
      let request = buffer + data
      guard let text = String(data: request, encoding: .utf8), text.contains("\r\n\r\n") else {
        self.readHandshake(connection, buffer: request)
        return
      }
      let keyLine = text.components(separatedBy: "\r\n").first {
        $0.lowercased().hasPrefix("sec-websocket-key:")
      }
      let key = (keyLine ?? "").dropFirst("sec-websocket-key:".count)
        .trimmingCharacters(in: .whitespaces)
      // RFC 6455 fixes SHA-1 for this handshake echo; it protects nothing here.
      let digest = Insecure.SHA1.hash(
        data: Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8)
      )
      let response =
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        + "Sec-WebSocket-Accept: \(Data(digest).base64EncodedString())\r\n\r\n"
      let hello = Data([0x81, 5]) + Data("hello".utf8)
      connection.send(content: Data(response.utf8) + hello, completion: .contentProcessed { _ in })
      self.closeAfterClientFrame(connection)
    }
  }

  private func closeAfterClientFrame(_ connection: NWConnection) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, _ in
      guard data != nil else {
        return
      }
      let reason = Data("retry_after_ms=5000".utf8)
      let frame = Data([0x88, UInt8(2 + reason.count), 0x03, 0xF5]) + reason
      connection.send(content: frame, completion: .contentProcessed { _ in })
    }
  }
}
