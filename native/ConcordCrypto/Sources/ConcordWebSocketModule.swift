import Foundation
import React

/// React Native event-emitting bridge for `ConcordWebSocketManager` (iOS TLS 1.3 WebSockets).
@objc(ConcordWebSocketModule)
final class ConcordWebSocketModule: RCTEventEmitter {
  private let lock = NSLock()
  private var hasListeners = false
  private var manager: ConcordWebSocketManager?

  override static func requiresMainQueueSetup() -> Bool { false }

  override func supportedEvents() -> [String]! {
    [
      "concordWebSocketOpen",
      "concordWebSocketMessage",
      "concordWebSocketError",
      "concordWebSocketClose",
    ]
  }

  override func startObserving() {
    lock.lock()
    hasListeners = true
    lock.unlock()
  }

  override func stopObserving() {
    lock.lock()
    hasListeners = false
    lock.unlock()
  }

  private func getOrCreateManager() -> ConcordWebSocketManager {
    lock.lock()
    defer { lock.unlock() }
    if let existing = manager {
      return existing
    }
    let created = ConcordWebSocketManager { [weak self] event in
      self?.handle(event)
    }
    manager = created
    return created
  }

  private func handle(_ event: ConcordWebSocketEvent) {
    lock.lock()
    let listening = hasListeners
    lock.unlock()
    guard listening else {
      return
    }

    switch event {
    case .open(let id):
      sendEvent(withName: "concordWebSocketOpen", body: ["id": id])
    case .message(let id, let data):
      sendEvent(withName: "concordWebSocketMessage", body: ["id": id, "data": data])
    case .error(let id):
      sendEvent(withName: "concordWebSocketError", body: ["id": id])
    case .close(let id, let code, let reason):
      sendEvent(
        withName: "concordWebSocketClose",
        body: ["id": id, "code": code, "reason": reason]
      )
    }
  }

  @objc func connect(_ socketId: String, url: String, origin: String) {
    getOrCreateManager().connect(id: socketId, urlString: url, origin: origin)
  }

  @objc func send(_ socketId: String, text: String) {
    lock.lock()
    let current = manager
    lock.unlock()
    current?.send(id: socketId, text: text)
  }

  @objc func close(_ socketId: String, code: NSInteger, reason: String) {
    lock.lock()
    let current = manager
    lock.unlock()
    current?.close(id: socketId, code: code, reason: reason)
  }

  override func invalidate() {
    lock.lock()
    let current = manager
    manager = nil
    hasListeners = false
    lock.unlock()
    current?.invalidate()
    super.invalidate()
  }
}
