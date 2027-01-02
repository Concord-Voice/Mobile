import CryptoKit
import Foundation
import Security
import XCTest
@testable import ConcordCrypto

private final class InMemoryAuthorityBacking: ConcordAuthorityBacking {
  var key: Data?
  var headers: [String: Data] = [:]
  var blobs: [String: Data] = [:]
  var highWaters: [String: Data] = [:]
  var failNextHeaderWrite = false

  func readKey() throws -> Data? { key }
  func writeKey(_ key: Data) throws { self.key = key }
  func readHeader(account: String) throws -> Data? { headers[account] }
  func writeHeader(account: String, data: Data) throws {
    if failNextHeaderWrite {
      failNextHeaderWrite = false
      throw ConcordCryptoError.keychainFailure
    }
    headers[account] = data
  }
  func readBlob(account: String, slot: Int) throws -> Data? { blobs["\(account)-\(slot)"] }
  func writeBlob(account: String, slot: Int, data: Data) throws { blobs["\(account)-\(slot)"] = data }
  func readHighWater(realmKey: String) throws -> Data? { highWaters[realmKey] }
  func writeHighWater(realmKey: String, data: Data) throws { highWaters[realmKey] = data }
  func clearAll() throws {
    key = nil
    headers.removeAll()
    blobs.removeAll()
    highWaters.removeAll()
  }
}

final class ConcordAuthorityTests: XCTestCase {
  private let realmId = "11111111-1111-4111-8111-111111111111"
  private let accountId = "22222222-2222-4222-8222-222222222222"
  private let deviceId = "33333333-3333-4333-8333-333333333333"

  func testDigestsAndCanonicalBase64() throws {
    let empty384 = ConcordAuthorityCrypto.sha384(Data())
    XCTAssertEqual(empty384.count, 48)
    XCTAssertEqual(
      empty384.map { String(format: "%02x", $0) }.joined(),
      "38b060a751ac96384cd9327eb1b1e36a21fdb71114be07434c0cc7bf63f6e1da274edebfe76f65fbd51ad2f14898b95b"
    )
    let abc512 = ConcordAuthorityCrypto.sha512(Data("abc".utf8))
    XCTAssertEqual(abc512.count, 64)
    XCTAssertEqual(
      abc512.prefix(8).map { String(format: "%02x", $0) }.joined(),
      "ddaf35a193617aba"
    )
    XCTAssertThrowsError(try ConcordAuthorityCrypto.decodeCanonicalBase64("not base64!"))
    XCTAssertThrowsError(try ConcordAuthorityCrypto.decodeCanonicalBase64("", allowEmpty: false))
    XCTAssertEqual(try ConcordAuthorityCrypto.decodeCanonicalBase64("", allowEmpty: true), Data())
  }

  func testP384SignatureAndTlsPin() throws {
    let priv = P384.Signing.PrivateKey()
    let point = priv.publicKey.x963Representation
    let msg = Data("concord-authority-p384-test".utf8)
    let sig = try priv.signature(for: msg)
    let raw96 = sig.rawRepresentation
    XCTAssertEqual(raw96.count, 96)
    XCTAssertTrue(ConcordAuthorityCrypto.verifyP384Signature(point: point, message: msg, signature: raw96))

    // Wrong message and flipped bit fail.
    XCTAssertFalse(ConcordAuthorityCrypto.verifyP384Signature(point: point, message: Data("other".utf8), signature: raw96))
    var flipped = raw96
    flipped[0] ^= 0x01
    XCTAssertFalse(ConcordAuthorityCrypto.verifyP384Signature(point: point, message: msg, signature: flipped))

    // ASN.1 DER signature must be rejected (P1363 only).
    XCTAssertFalse(ConcordAuthorityCrypto.verifyP384Signature(point: point, message: msg, signature: sig.derRepresentation))

    // Compressed / hybrid / wrong-length points rejected.
    XCTAssertFalse(ConcordAuthorityCrypto.verifyP384Signature(point: priv.publicKey.compressedRepresentation, message: msg, signature: raw96))
    var hybrid = point
    hybrid[0] = 0x06
    XCTAssertFalse(ConcordAuthorityCrypto.verifyP384Signature(point: hybrid, message: msg, signature: raw96))

    // Zero r / s rejected.
    XCTAssertFalse(ConcordAuthorityCrypto.verifyP384Signature(point: point, message: msg, signature: Data(count: 96)))

    // TLS pin matches SHA-384(P384_SPKI_PREFIX || point).
    let pin = try ConcordAuthorityCrypto.p384TlsPin(point)
    XCTAssertEqual(pin.count, 48)
    XCTAssertEqual(pin, ConcordAuthorityCrypto.sha384(ConcordAuthorityCrypto.p384SpkiPrefix + point))
    XCTAssertThrowsError(try ConcordAuthorityCrypto.p384TlsPin(hybrid))
  }

  func testRsaEkSpkiAndPssSha256() throws {
    let (priv, pub) = try ConcordCrypto.generateRSAKeyPair()
    let spki = try ConcordCrypto.spki(publicKey: pub)
    XCTAssertEqual(spki.count, 550)
    XCTAssertTrue(ConcordAuthorityCrypto.validateRsa4096EkSpki(spki))
    XCTAssertFalse(ConcordAuthorityCrypto.validateRsa4096EkSpki(spki + Data([0x00])))
    var badSpki = spki
    badSpki[10] ^= 0xff
    XCTAssertFalse(ConcordAuthorityCrypto.validateRsa4096EkSpki(badSpki))

    let msg = Data("legacy-ek-pop-test".utf8)
    var err: Unmanaged<CFError>?
    guard let pssSig = SecKeyCreateSignature(priv, .rsaSignatureMessagePSSSHA256, msg as CFData, &err) as Data? else {
      return XCTFail("SecKeyCreateSignature PSS failed")
    }
    XCTAssertEqual(pssSig.count, 512)
    XCTAssertTrue(ConcordAuthorityCrypto.verifyRsaPssSha256(spki: spki, message: msg, signature: pssSig))
    XCTAssertFalse(ConcordAuthorityCrypto.verifyRsaPssSha256(spki: spki, message: Data("bad".utf8), signature: pssSig))
    XCTAssertFalse(ConcordAuthorityCrypto.verifyRsaPssSha256(spki: spki, message: msg, signature: pssSig.dropLast()))

    // PKCS#1 v1.5 signature must be rejected by PSS verifier.
    guard let pkcs1Sig = SecKeyCreateSignature(priv, .rsaSignatureMessagePKCS1v15SHA256, msg as CFData, &err) as Data? else {
      return XCTFail("SecKeyCreateSignature PKCS1 failed")
    }
    XCTAssertFalse(ConcordAuthorityCrypto.verifyRsaPssSha256(spki: spki, message: msg, signature: pkcs1Sig))
  }

  func testDeviceWrapRoundTripAndNegativeChecks() throws {
    let service = ConcordCryptoService()
    let dkx = service.generateAuthorityDkxKeyPair()
    let dkxHandle = dkx["privateKeyHandle"]!
    let dkxPubB64 = dkx["publicKeyBase64"]!

    let (ekPriv, ekPub) = try ConcordCrypto.generateRSAKeyPair()
    let ekSpki = try ConcordCrypto.spki(publicKey: ekPub)
    let ekHandle = service.store.add(.rsaPrivate(ekPriv))

    let rootKey = P384.Signing.PrivateKey()
    let rootPoint = rootKey.publicKey.x963Representation
    let rootHandle = service.store.add(.authorityRoot(rootKey))
    let digest = ConcordAuthorityCrypto.sha384(Data("entry".utf8))
    let digestB64 = digest.base64EncodedString()

    // Round-trip WITH root (expectRoot = true).
    let sealed = try service.sealDeviceWrap(
      realmId: realmId,
      accountId: accountId,
      recipientDeviceId: deviceId,
      recipientDkxBase64: dkxPubB64,
      deviceEntryDigestBase64: digestB64,
      ekPrivateKeyHandle: ekHandle,
      rootPrivateKeyHandle: rootHandle
    )
    let countBefore = service.store.count
    let opened = try service.openDeviceWrap(
      dkxPrivateKeyHandle: dkxHandle,
      realmId: realmId,
      accountId: accountId,
      recipientDeviceId: deviceId,
      deviceEntryDigestBase64: digestB64,
      epkBase64: sealed["epkBase64"]!,
      nonceBase64: sealed["nonceBase64"]!,
      ciphertextBase64: sealed["ciphertextBase64"]!,
      expectRoot: true,
      expectedRootPointBase64: rootPoint.base64EncodedString(),
      expectedEkSpkiBase64: ekSpki.base64EncodedString()
    )
    XCTAssertEqual(service.store.count, countBefore + 2)
    XCTAssertTrue(opened["rootPrivateKeyHandle"] is String)

    // Wrong-kind handle rejected.
    XCTAssertThrowsError(
      try service.openDeviceWrap(
        dkxPrivateKeyHandle: rootHandle,
        realmId: realmId,
        accountId: accountId,
        recipientDeviceId: deviceId,
        deviceEntryDigestBase64: digestB64,
        epkBase64: sealed["epkBase64"]!,
        nonceBase64: sealed["nonceBase64"]!,
        ciphertextBase64: sealed["ciphertextBase64"]!,
        expectRoot: true,
        expectedRootPointBase64: rootPoint.base64EncodedString(),
        expectedEkSpkiBase64: ekSpki.base64EncodedString()
      )
    ) { err in
      XCTAssertEqual(err as? ConcordCryptoError, .wrongKeyKind)
    }

    // Check 2 mismatch (expectRoot = false on wrap carrying root) allocates zero handles.
    let beforeFail = service.store.count
    XCTAssertThrowsError(
      try service.openDeviceWrap(
        dkxPrivateKeyHandle: dkxHandle,
        realmId: realmId,
        accountId: accountId,
        recipientDeviceId: deviceId,
        deviceEntryDigestBase64: digestB64,
        epkBase64: sealed["epkBase64"]!,
        nonceBase64: sealed["nonceBase64"]!,
        ciphertextBase64: sealed["ciphertextBase64"]!,
        expectRoot: false,
        expectedRootPointBase64: nil,
        expectedEkSpkiBase64: ekSpki.base64EncodedString()
      )
    ) { err in
      XCTAssertEqual(err as? ConcordCryptoError, .authenticationFailed)
    }
    XCTAssertEqual(service.store.count, beforeFail)

    // Lying [1] publicKey in canonical 185B P-384 PKCS#8 rejected.
    let otherRoot = P384.Signing.PrivateKey()
    var lyingPkcs8 = ConcordAuthorityCrypto.encodeCanonicalP384Pkcs8(rootKey)
    lyingPkcs8.replaceSubrange(88..<185, with: otherRoot.publicKey.x963Representation)
    let eph = P384.KeyAgreement.PrivateKey()
    let nonce = Data(repeating: 0x11, count: 12)
    let badSeal = try ConcordAuthorityCrypto.sealWrapDeterministic(
      ephemeralKey: eph,
      nonce: nonce,
      realmId: realmId,
      accountId: accountId,
      recipientDeviceId: deviceId,
      recipientDkx: try ConcordAuthorityCrypto.decodeCanonicalBase64(dkxPubB64),
      deviceEntryDigest: digest,
      rootPkcs8: lyingPkcs8,
      ekPkcs8: try ConcordCrypto.pkcs8(privateKey: ekPriv)
    )
    XCTAssertThrowsError(
      try service.openDeviceWrap(
        dkxPrivateKeyHandle: dkxHandle,
        realmId: realmId,
        accountId: accountId,
        recipientDeviceId: deviceId,
        deviceEntryDigestBase64: digestB64,
        epkBase64: badSeal.epk.base64EncodedString(),
        nonceBase64: badSeal.nonce.base64EncodedString(),
        ciphertextBase64: badSeal.ciphertext.base64EncodedString(),
        expectRoot: true,
        expectedRootPointBase64: otherRoot.publicKey.x963Representation.base64EncodedString(),
        expectedEkSpkiBase64: ekSpki.base64EncodedString()
      )
    ) { err in
      XCTAssertEqual(err as? ConcordCryptoError, .authenticationFailed)
    }
    XCTAssertEqual(service.store.count, beforeFail)
  }

  private func makeChainHeadB64(seq: Int, marker: String) -> String {
    let headResultB64: String
    let seqIndex: String
    if seq == 0 {
      headResultB64 = ""
      seqIndex = "[]"
    } else {
      var res = Array(repeating: "\"\"", count: 27)
      res[0] = "\"concord-account-authority\""
      res[1] = "1"
      res[2] = "\"result\""
      res[3] = "\"\(realmId)\""
      res[4] = "\"\(accountId)\""
      res[5] = "\"\(marker)\""
      res[9] = "\(seq)"
      let resBytes = Data(("[" + res.joined(separator: ",") + "]").utf8)
      headResultB64 = resBytes.base64EncodedString()
      seqIndex = "[" + Array(repeating: "\"\"", count: seq).joined(separator: ",") + "]"
    }
    var arr = Array(repeating: "\"\"", count: 16)
    arr[0] = "\"concord-account-authority\""
    arr[1] = "1"
    arr[2] = "\"chain-head\""
    arr[3] = "\"\(realmId)\""
    arr[4] = "\"\(accountId)\""
    arr[5] = "\"\(headResultB64)\""
    arr[12] = seqIndex
    return Data(("[" + arr.joined(separator: ",") + "]").utf8).base64EncodedString()
  }

  func testMonotonicAuthorityStoreAndTamperFailClosed() throws {
    let backing = InMemoryAuthorityBacking()
    let store = ConcordAuthorityStore(backing: backing)
    let pin = Data(repeating: 0xab, count: 48).base64EncodedString()

    XCTAssertNil(try store.loadHead(realmId: realmId, accountId: accountId))

    let h0 = makeChainHeadB64(seq: 0, marker: "g")
    // Interrupted first save leaves no committed header and must not brick subsequent loads/saves.
    backing.failNextHeaderWrite = true
    XCTAssertThrowsError(
      try store.saveHead(
        realmId: realmId, accountId: accountId,
        chainHeadBase64: h0, deviceHeadBase64: nil,
        everEnrolled: false, pinBase64: "", acceptedPinBase64: ""
      )
    )
    XCTAssertNil(try store.loadHead(realmId: realmId, accountId: accountId))

    try store.saveHead(
      realmId: realmId, accountId: accountId,
      chainHeadBase64: h0, deviceHeadBase64: nil,
      everEnrolled: false, pinBase64: "", acceptedPinBase64: ""
    )

    let h1 = makeChainHeadB64(seq: 1, marker: "a")
    // Interrupted update preserves the previously committed slot (h0) intact.
    backing.failNextHeaderWrite = true
    XCTAssertThrowsError(
      try store.saveHead(
        realmId: realmId, accountId: accountId,
        chainHeadBase64: h1, deviceHeadBase64: nil,
        everEnrolled: true, pinBase64: pin, acceptedPinBase64: ""
      )
    )
    XCTAssertEqual(
      try store.loadHead(realmId: realmId, accountId: accountId)?.chainHeadBase64,
      h0
    )

    try store.saveHead(
      realmId: realmId, accountId: accountId,
      chainHeadBase64: h1, deviceHeadBase64: nil,
      everEnrolled: true, pinBase64: pin, acceptedPinBase64: ""
    )

    // Rollback to seq 0 refused.
    XCTAssertThrowsError(
      try store.saveHead(
        realmId: realmId, accountId: accountId,
        chainHeadBase64: h0, deviceHeadBase64: nil,
        everEnrolled: true, pinBase64: pin, acceptedPinBase64: ""
      )
    ) { err in XCTAssertEqual(err as? ConcordCryptoError, .rollbackRefused) }

    // Same-seq fork refused.
    let h1Fork = makeChainHeadB64(seq: 1, marker: "fork")
    XCTAssertThrowsError(
      try store.saveHead(
        realmId: realmId, accountId: accountId,
        chainHeadBase64: h1Fork, deviceHeadBase64: nil,
        everEnrolled: true, pinBase64: pin, acceptedPinBase64: ""
      )
    ) { err in XCTAssertEqual(err as? ConcordCryptoError, .rollbackRefused) }

    // everEnrolled rollback & pin mutation refused.
    XCTAssertThrowsError(
      try store.saveHead(
        realmId: realmId, accountId: accountId,
        chainHeadBase64: h1, deviceHeadBase64: nil,
        everEnrolled: false, pinBase64: pin, acceptedPinBase64: ""
      )
    ) { err in XCTAssertEqual(err as? ConcordCryptoError, .rollbackRefused) }

    // HighWater monotonicity.
    try store.saveHighWater(realmId: realmId, gen: 1, serial: 5, minValid: 2)
    XCTAssertEqual(try store.loadHighWater(realmId: realmId), RealmHighWater(gen: 1, serial: 5, minValid: 2))
    XCTAssertThrowsError(
      try store.saveHighWater(realmId: realmId, gen: 1, serial: 4, minValid: 9)
    ) { err in XCTAssertEqual(err as? ConcordCryptoError, .rollbackRefused) }

    // Tampered active encrypted slot fails closed and is NEVER deleted.
    for key in Array(backing.blobs.keys) {
      var tampered = backing.blobs[key]!
      tampered[tampered.count - 1] ^= 0xff
      backing.blobs[key] = tampered
    }
    XCTAssertThrowsError(try store.loadHead(realmId: realmId, accountId: accountId)) { err in
      XCTAssertEqual(err as? ConcordCryptoError, .headTampered)
    }
    // Second read STILL fails closed (blob preserved).
    XCTAssertThrowsError(try store.loadHead(realmId: realmId, accountId: accountId)) { err in
      XCTAssertEqual(err as? ConcordCryptoError, .headTampered)
    }
  }

  func testRsaPssSha256SignAndVerifyRoundTrip() throws {
    let service = ConcordCryptoService()
    defer { service.store.releaseAll() }
    let created = try service.createIdentityKey()
    let privateKeyHandle = try XCTUnwrap(created["privateKeyHandle"])
    let spkiBase64 = try XCTUnwrap(created["publicKeySpkiBase64"])
    let message = Data("report/v1\ncanonical_version=1".utf8)
    let messageBase64 = message.base64EncodedString()
    let signatureBase64 = try service.signRsaPssSha256(
      privateKeyHandle: privateKeyHandle, messageBase64: messageBase64)
    let signature = try XCTUnwrap(Data(base64Encoded: signatureBase64))
    XCTAssertEqual(signature.count, ConcordAuthorityCrypto.rsaPssSigLength)
    XCTAssertTrue(
      try service.verifyRsaPssSha256(
        spkiBase64: spkiBase64, messageBase64: messageBase64, signatureBase64: signatureBase64))
    var tampered = message
    tampered[0] ^= 0x01
    XCTAssertFalse(
      try service.verifyRsaPssSha256(
        spkiBase64: spkiBase64,
        messageBase64: tampered.base64EncodedString(),
        signatureBase64: signatureBase64))
  }
}
