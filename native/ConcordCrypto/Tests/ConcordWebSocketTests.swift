import Foundation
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
}
