import CryptoKit
import Foundation
import XCTest

@testable import ConcordCrypto

/// Parity tests kept separate from ConcordCryptoTests so devices.mjs's 16-test allowlist stays exact.
final class ConcordCryptoParityTests: XCTestCase {
  func testPBKDF2DerivesDeterministic600kKeyAndSeparatesPreferences() throws {
    let salt = Data(repeating: 0x11, count: 16)
    let k1 = try ConcordCrypto.derivePBKDF2(password: "pässwörd-🔑", salt: salt) // pragma: allowlist secret
    let k2 = try ConcordCrypto.derivePBKDF2(password: "pässwörd-🔑", salt: salt) // pragma: allowlist secret
    let prefs = try ConcordCrypto.derivePreferencesKeyPBKDF2(password: "pässwörd-🔑", salt: salt) // pragma: allowlist secret
    let d1 = k1.withUnsafeBytes { Data($0) }
    let d2 = k2.withUnsafeBytes { Data($0) }
    let dp = prefs.withUnsafeBytes { Data($0) }
    XCTAssertEqual(d1.count, 32)
    XCTAssertEqual(d1, d2)
    XCTAssertNotEqual(d1, dp)
  }

  func testUnicodeScalarValidationRejectsLoneSurrogates() throws {
    XCTAssertEqual(try ConcordCrypto.validateUnicodeScalars("hello-🔑" as NSString), "hello-🔑")
    let loneHigh = NSString(characters: [0xD800], length: 1)
    let loneLow = NSString(characters: [0xDC00], length: 1)
    XCTAssertThrowsError(try ConcordCrypto.validateUnicodeScalars(loneHigh)) {
      XCTAssertEqual($0 as? ConcordCryptoError, .invalidUnicode)
    }
    XCTAssertThrowsError(try ConcordCrypto.validateUnicodeScalars(loneLow)) {
      XCTAssertEqual($0 as? ConcordCryptoError, .invalidUnicode)
    }
  }

  func testEmptyPasswordArgon2idAndBlobRoundTrip() throws {
    let salt = Data(repeating: 0x22, count: 16)
    let key = try ConcordCrypto.deriveArgon2id(password: "", salt: salt)
    XCTAssertEqual(key.bitCount, 256)
    let json = "{\"theme\":\"concord\",\"density\":\"compact\"}"
    let sealed = try ConcordCrypto.encryptBlob(json, preferencesKey: key)
    XCTAssertEqual(try ConcordCrypto.decryptBlob(sealed, preferencesKey: key), json)
  }

  /// A legacy account as a sign-in opens it: the key and the preferences key.
  private func legacyIdentity(_ service: ConcordCryptoService, password: String) throws
    -> (priv: String, prefs: String, spki: String)
  {
    let created = try service.createIdentity(password: password)
    let opened = try service.unlockIdentityWithPreferences(
      password: password,
      saltBase64: try XCTUnwrap(created["keyDerivationSalt"]),
      wrappedPrivateKeyBase64: try XCTUnwrap(created["wrappedPrivateKeyBase64"]),
      keyDerivationAlg: "argon2id")
    XCTAssertEqual(opened["publicKeySpkiBase64"], created["publicKeySpkiBase64"])
    return (
      try XCTUnwrap(opened["privateKeyHandle"]),
      try XCTUnwrap(opened["preferencesKeyHandle"]),
      try XCTUnwrap(opened["publicKeySpkiBase64"])
    )
  }

  func testKeyStoreEnforcesSevenPurposeSeparatedKinds() throws {
    let service = ConcordCryptoService()
    let channel = service.generateChannelKey()
    let (priv, prefs, spki) = try legacyIdentity(service, password: "pw-12345678") // pragma: allowlist secret
    let tdr = try service.generateDeviceRecoveryKeyPair()
    let tdrPriv = try XCTUnwrap(tdr["privateKeyHandle"])

    XCTAssertThrowsError(try service.wrapChannelKey(channelKeyHandle: prefs, publicKeySpkiBase64: spki)) {
      XCTAssertEqual($0 as? ConcordCryptoError, .wrongKeyKind)
    }
    XCTAssertThrowsError(try service.encryptMessage("hi", channelKeyHandle: prefs)) {
      XCTAssertEqual($0 as? ConcordCryptoError, .wrongKeyKind)
    }
    XCTAssertThrowsError(try service.encryptBlob("{}", preferencesKeyHandle: channel)) {
      XCTAssertEqual($0 as? ConcordCryptoError, .wrongKeyKind)
    }
    XCTAssertThrowsError(try service.encryptMessage("hi", channelKeyHandle: tdrPriv)) {
      XCTAssertEqual($0 as? ConcordCryptoError, .wrongKeyKind)
    }
    XCTAssertThrowsError(try service.publicKeySpki(privateKeyHandle: priv + "X")) {
      XCTAssertEqual($0 as? ConcordCryptoError, .unknownHandle)
    }
    service.store.releaseAll()
  }

  func testBiometricBundleEncodesV2AndReadsLegacyV1() throws {
    let fakePkcs8 = Data([0x30, 0x05, 0x01, 0x02, 0x03, 0x04, 0x05])
    let prefs = SymmetricKey(size: .bits256)
    let v2 = ConcordKeychain.encodeBundle(pkcs8: fakePkcs8, preferencesKey: prefs)
    XCTAssertEqual(v2.first, 0x02)
    let decodedV2 = try ConcordKeychain.decodeBundle(v2)
    XCTAssertEqual(decodedV2.pkcs8, fakePkcs8)
    XCTAssertEqual(decodedV2.preferencesKey?.withUnsafeBytes { Data($0) }, prefs.withUnsafeBytes { Data($0) })

    let decodedV1 = try ConcordKeychain.decodeBundle(fakePkcs8)
    XCTAssertEqual(decodedV1.pkcs8, fakePkcs8)
    XCTAssertNil(decodedV1.preferencesKey)
  }

  func testRecoveryKeyRoundTripWithTwoSalts() throws {
    let service = ConcordCryptoService()
    let (priv, prefs, spki) = try legacyIdentity(service, password: "old-password") // pragma: allowlist secret
    let rk = try service.generateRecoveryKey()
    let wrapped = try service.wrapKeysWithRecoveryKey(
      privateKeyHandle: priv, preferencesKeyHandle: prefs, recoveryKeyBase58: rk)
    XCTAssertNotEqual(
      wrapped["privateKeySaltBase64"] as? String,
      wrapped["preferencesKeySaltBase64"] as? String)
    let recovered = try service.unwrapKeysWithRecoveryKey(
      wrappedPrivateKeyBase64: try XCTUnwrap(wrapped["wrappedPrivateKeyBase64"] as? String),
      privateKeySaltBase64: try XCTUnwrap(wrapped["privateKeySaltBase64"] as? String),
      wrappedPreferencesKeyBase64: wrapped["wrappedPreferencesKeyBase64"] as? String,
      preferencesKeySaltBase64: wrapped["preferencesKeySaltBase64"] as? String,
      recoveryKeyBase58: rk)
    XCTAssertEqual(recovered["publicKeySpkiBase64"] as? String, spki)
    let rawPair = try ConcordCrypto.generateRSAKeyPair()
    XCTAssertThrowsError(try ConcordCrypto.spki(publicKey: rawPair.privateKey)) {
      XCTAssertEqual($0 as? ConcordCryptoError, .wrongKeyKind)
    }
    service.store.releaseAll()
  }

  func testSplitCredentialWrapsOpensAndMovesDocuments() throws {
    let service = ConcordCryptoService()
    let realm = "11111111-1111-4111-8111-111111111111"
    func derive(_ password: String) throws -> [String: String] {
      let subject = try service.randomBytes(count: 32)
      let salt = try service.randomBytes(count: 16)
      return try service.deriveSplitCredential(
        password: password,
        descriptorUtf8:
          "[\"split-auth-wrap-v1\",\"\(realm)\",\"\(subject)\",1,\"\(salt)\",65536,3,4]",
        authenticatedRealm: realm)
    }
    let first = try derive("first")
    let second = try derive("second")
    let key = try service.createIdentityKey()
    let wrap = try XCTUnwrap(first["wrapKeyHandle"])
    let wrapped = try service.rewrapIdentityWithSplitWrapKey(
      privateKeyHandle: try XCTUnwrap(key["privateKeyHandle"]), wrapKeyHandle: wrap)
    let opened = try service.unwrapIdentityWithSplitWrapKey(
      wrappedPrivateKeyBase64: wrapped, wrapKeyHandle: wrap)
    XCTAssertEqual(key["publicKeySpkiBase64"], opened["publicKeySpkiBase64"])
    let otherWrap = try XCTUnwrap(second["wrapKeyHandle"])
    XCTAssertThrowsError(
      try service.unwrapIdentityWithSplitWrapKey(
        wrappedPrivateKeyBase64: wrapped, wrapKeyHandle: otherWrap)
    ) { XCTAssertEqual($0 as? ConcordCryptoError, .authenticationFailed) }

    let from = try XCTUnwrap(first["preferencesKeyHandle"])
    let to = try XCTUnwrap(second["preferencesKeyHandle"])
    XCTAssertThrowsError(
      try service.unwrapIdentityWithSplitWrapKey(
        wrappedPrivateKeyBase64: wrapped, wrapKeyHandle: from)
    ) { XCTAssertEqual($0 as? ConcordCryptoError, .wrongKeyKind) }
    // Not UTF-8, so a copy that goes through text would change it.
    let bytes = Data([0xEF, 0xBB, 0xBF, 0xFF, 0x00])
    let old = try ConcordCrypto.seal(bytes, key: try service.store.preferencesKey(from))
      .base64EncodedString()
    let moved = try XCTUnwrap(
      Data(
        base64Encoded: try service.reencryptBlob(
          ciphertextBase64: old, fromKeyHandle: from, toKeyHandle: to)))
    XCTAssertEqual(try ConcordCrypto.open(moved, key: try service.store.preferencesKey(to)), bytes)
    XCTAssertThrowsError(
      try service.reencryptBlob(ciphertextBase64: old, fromKeyHandle: to, toKeyHandle: from)
    ) { XCTAssertEqual($0 as? ConcordCryptoError, .authenticationFailed) }
    XCTAssertThrowsError(
      try service.reencryptBlob(ciphertextBase64: old, fromKeyHandle: wrap, toKeyHandle: to)
    ) { XCTAssertEqual($0 as? ConcordCryptoError, .wrongKeyKind) }
    for count in [0, 15, 33] {
      XCTAssertThrowsError(try service.randomBytes(count: count)) {
        XCTAssertEqual($0 as? ConcordCryptoError, .invalidInput)
      }
    }
    service.store.releaseAll()
  }

  func testTrustedRecoveryV2VectorsMatchPinnedBytes() throws {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent()
      .appendingPathComponent("trusted-recovery-v2-vectors.json")
    let raw = try Data(contentsOf: url)
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: raw) as? [String: Any])
    let reqScalar = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(json["requester_private_scalar"] as? String)))
    let resScalar = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(json["responder_private_scalar"] as? String)))
    let reqPriv = try P384.KeyAgreement.PrivateKey(rawRepresentation: reqScalar)
    let resPriv = try P384.KeyAgreement.PrivateKey(rawRepresentation: resScalar)
    let transcript = Data(try XCTUnwrap(json["canonical_transcript"] as? String).utf8)
    let expectedHash = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(json["transcript_hash"] as? String)))
    let expectedEncKey = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(json["encryption_key"] as? String)))
    let expectedFp = try XCTUnwrap(json["fingerprint"] as? String)
    let iv = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(json["iv"] as? String)))
    let plaintext = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(json["plaintext"] as? String)))
    let expectedPayload = try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(json["encrypted_payload"] as? String)))

    let reqSession = try ConcordRecovery.deriveTdrSession(
      privateKey: reqPriv, peerPublicKeyX963: resPriv.publicKey.x963Representation,
      canonicalTranscript: transcript)
    let resSession = try ConcordRecovery.deriveTdrSession(
      privateKey: resPriv, peerPublicKeyX963: reqPriv.publicKey.x963Representation,
      canonicalTranscript: transcript)
    XCTAssertEqual(reqSession.transcriptHash, expectedHash)
    XCTAssertEqual(resSession.transcriptHash, expectedHash)
    XCTAssertEqual(reqSession.encryptionKey.withUnsafeBytes { Data($0) }, expectedEncKey)
    XCTAssertEqual(reqSession.fingerprint, expectedFp)
    XCTAssertEqual(resSession.fingerprint, expectedFp)

    let sealed = try ConcordRecovery.encryptTdrApproval(
      pkcs8: plaintext, sessionKey: resSession.encryptionKey, transcriptHash: expectedHash, iv: iv)
    XCTAssertEqual(sealed, expectedPayload)
    XCTAssertEqual(
      try ConcordRecovery.decryptTdrApproval(
        envelope: sealed, sessionKey: reqSession.encryptionKey, transcriptHash: expectedHash),
      plaintext)

    // Reject wrong version byte and off-curve / wrong-length key.
    var badVersion = sealed
    badVersion[0] = 0x01
    XCTAssertThrowsError(
      try ConcordRecovery.decryptTdrApproval(
        envelope: badVersion, sessionKey: reqSession.encryptionKey, transcriptHash: expectedHash))
    XCTAssertThrowsError(
      try ConcordRecovery.deriveTdrSession(
        privateKey: reqPriv, peerPublicKeyX963: Data(repeating: 0x04, count: 96),
        canonicalTranscript: transcript))
  }

  func testChunkedAttachmentV2V3EncryptDecryptAndFreshIV() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("concord-att-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let key = SymmetricKey(size: .bits256)
    let plain = Data((0..<(8_388_608 + 1024)).map { UInt8($0 & 0xff) })
    let src = tmp.appendingPathComponent("src.bin")
    try plain.write(to: src)

    for version: UInt8 in [2, 3] {
      let header = try ConcordAttachment.makeHeader(version: version, plaintextBytes: Int64(plain.count))
      XCTAssertEqual(header.totalChunks, 2)
      let combined = tmp.appendingPathComponent("combined-v\(version).enc")
      let out = tmp.appendingPathComponent("out-v\(version).bin")
      var assembled = Data()
      var firstPart0 = Data()
      for i in 0..<header.totalChunks {
        let part = tmp.appendingPathComponent("p-\(version)-\(i).part")
        _ = try ConcordAttachment.encryptChunk(from: src, to: part, header: header, chunkIndex: i, key: key)
        let bytes = try Data(contentsOf: part)
        if i == 0 { firstPart0 = bytes }
        assembled.append(bytes)
      }
      // Fresh IV on retry of chunk 0.
      let retryPart0 = tmp.appendingPathComponent("p-\(version)-0-retry.part")
      _ = try ConcordAttachment.encryptChunk(from: src, to: retryPart0, header: header, chunkIndex: 0, key: key)
      XCTAssertNotEqual(try Data(contentsOf: retryPart0), firstPart0)

      XCTAssertEqual(
        Int64(assembled.count),
        try ConcordAttachment.expectedCiphertextLength(version: version, plaintextBytes: Int64(plain.count)))
      try assembled.write(to: combined)
      try ConcordAttachment.decrypt(at: combined, to: out, key: key)
      XCTAssertEqual(try Data(contentsOf: out), plain)
    }
  }

  func testDormantAttachmentV4MultiChunkTamperRegression() throws {
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("concord-v4-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }
    let key = SymmetricKey(size: .bits256)
    let fileNonce = Data(repeating: 0x5A, count: 16)
    let fileNonceB64 = fileNonce.base64EncodedString()
    let base = ConcordNonmediaV1.AttachmentV4Base(
      realm: "11111111-1111-4111-8111-111111111111",
      scope: "channel",
      scopeId: "22222222-2222-4222-8222-222222222222",
      fileId: "33333333-3333-4333-8333-333333333333",
      uploaderId: "44444444-4444-4444-8444-444444444444",
      keyEpoch: 7)
    let chunk0Len = 8_388_608 - 28
    let chunk1Len = 8_388_608
    let chunk2Len = 128
    let parts = [
      Data(repeating: 0x01, count: chunk0Len),
      Data(repeating: 0x02, count: chunk1Len),
      Data(repeating: 0x03, count: chunk2Len),
    ]
    let hdr = ConcordAttachment.encodeHeader(
      ConcordAttachment.Header(version: 4, flags: 0, chunkSize: 8_388_608, totalChunks: 3, nonce: fileNonce))
    var blob = hdr
    for (idx, pt) in parts.enumerated() {
      let aad = try ConcordNonmediaV1.encodeContext(
        tag: "attachment-v4",
        fields: [base.realm, base.scope, base.scopeId, base.fileId, base.uploaderId, base.keyEpoch, fileNonceB64, 0, idx, 3, 8_388_608])
      blob.append(try ConcordCrypto.seal(pt, key: key, aad: aad))
    }
    let input = tmp.appendingPathComponent("v4.enc")
    let output = tmp.appendingPathComponent("v4.bin")
    try blob.write(to: input)
    try ConcordAttachment.decryptV4(at: input, to: output, key: key, baseContext: base)
    XCTAssertEqual(try Data(contentsOf: output), parts.reduce(Data(), +))

    // Wrong uploader_id must fail closed and leave no plaintext output.
    let badBase = ConcordNonmediaV1.AttachmentV4Base(
      realm: base.realm, scope: base.scope, scopeId: base.scopeId, fileId: base.fileId,
      uploaderId: "55555555-5555-4555-8555-555555555555", keyEpoch: base.keyEpoch)
    XCTAssertThrowsError(try ConcordAttachment.decryptV4(at: input, to: output, key: key, baseContext: badBase)) {
      XCTAssertEqual($0 as? ConcordCryptoError, .authenticationFailed)
    }
    XCTAssertFalse(FileManager.default.fileExists(atPath: output.path))
  }

  func testDPoPProofFormattingAndRFC7638Thumbprint() throws {
    let key = P256.Signing.PrivateKey()
    let rawPub = key.publicKey.rawRepresentation
    let (_, _, jkt) = try ConcordSessionBindingStore.jwkThumbprint(rawPublicKey64: rawPub)
    XCTAssertEqual(jkt.count, 43)

    let loginProof = try ConcordSessionBindingStore.formatDPoPProof(
      rawPublicKey64: rawPub, method: "POST", url: "https://api.example.test/api/v1/auth/login",
      refreshToken: nil, iatSeconds: 1_700_000_000, jti: "jti-1"
    ) { try key.signature(for: $0).rawRepresentation }
    let loginParts = loginProof.split(separator: ".")
    XCTAssertEqual(loginParts.count, 3)

    let refreshProof = try ConcordSessionBindingStore.formatDPoPProof(
      rawPublicKey64: rawPub, method: "POST", url: "https://api.example.test/api/v1/auth/refresh",
      refreshToken: "rt-secret", iatSeconds: 1_700_000_000, jti: "jti-2"
    ) { try key.signature(for: $0).rawRepresentation }
    let refreshParts = refreshProof.split(separator: ".")
    XCTAssertEqual(refreshParts.count, 3)

    let b64 = String(refreshParts[1])
      .replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    let padded = b64 + String(repeating: "=", count: (4 - b64.count % 4) % 4)
    let claims = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(Data(base64Encoded: padded))) as? [String: Any])
    XCTAssertNotNil(claims["rth"])
    XCTAssertEqual(claims["htm"] as? String, "POST")
    XCTAssertThrowsError(
      try ConcordSessionBindingStore.validateDPoPTarget(
        method: "POST", url: "https://api.example.test/api/v1/auth/refresh?x=1"))
  }
}
