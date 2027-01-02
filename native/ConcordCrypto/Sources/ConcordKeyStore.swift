import CryptoKit
import Foundation
import ImageIO
import Security

/// Purpose-separated in-memory key handles. JavaScript only ever holds an opaque uppercase UUID
/// handle string; key bytes stay native. Wrong-kind and unknown handles fail closed.
public final class ConcordKeyStore {
  enum Entry {
    case channelKey(SymmetricKey)
    case preferencesKey(SymmetricKey)
    case rsaPrivate(SecKey)
    case p384Private(P384.KeyAgreement.PrivateKey)
    case tdrSessionKey(SymmetricKey)
    case splitWrapKey(SymmetricKey)
    case upgradeSecret(SymmetricKey)
    case authorityDkx(P384.KeyAgreement.PrivateKey)
    case authorityRoot(P384.Signing.PrivateKey)
  }

  private var entries: [String: Entry] = [:]
  private let lock = NSLock()

  public init() {}

  func add(_ entry: Entry) -> String {
    let handle = UUID().uuidString
    lock.lock()
    defer { lock.unlock() }
    entries[handle] = entry
    return handle
  }

  func channelKey(_ handle: String) throws -> SymmetricKey {
    guard case .channelKey(let key) = try entry(handle) else {
      throw ConcordCryptoError.wrongKeyKind
    }
    return key
  }

  func preferencesKey(_ handle: String) throws -> SymmetricKey {
    guard case .preferencesKey(let key) = try entry(handle) else {
      throw ConcordCryptoError.wrongKeyKind
    }
    return key
  }

  func rsaPrivate(_ handle: String) throws -> SecKey {
    guard case .rsaPrivate(let key) = try entry(handle) else {
      throw ConcordCryptoError.wrongKeyKind
    }
    return key
  }

  func p384Private(_ handle: String) throws -> P384.KeyAgreement.PrivateKey {
    guard case .p384Private(let key) = try entry(handle) else {
      throw ConcordCryptoError.wrongKeyKind
    }
    return key
  }

  func takeTdrSessionKey(_ handle: String) throws -> SymmetricKey {
    lock.lock()
    defer { lock.unlock() }
    guard let entry = entries[handle] else { throw ConcordCryptoError.unknownHandle }
    guard case .tdrSessionKey(let key) = entry else { throw ConcordCryptoError.wrongKeyKind }
    entries.removeValue(forKey: handle)
    return key
  }

  func splitWrapKey(_ handle: String) throws -> SymmetricKey {
    guard case .splitWrapKey(let key) = try entry(handle) else {
      throw ConcordCryptoError.wrongKeyKind
    }
    return key
  }

  func takeUpgradeSecret(_ handle: String) throws -> SymmetricKey {
    lock.lock()
    defer { lock.unlock() }
    guard let entry = entries[handle] else { throw ConcordCryptoError.unknownHandle }
    guard case .upgradeSecret(let key) = entry else { throw ConcordCryptoError.wrongKeyKind }
    entries.removeValue(forKey: handle)
    return key
  }

  func authorityDkx(_ handle: String) throws -> P384.KeyAgreement.PrivateKey {
    guard case .authorityDkx(let key) = try entry(handle) else {
      throw ConcordCryptoError.wrongKeyKind
    }
    return key
  }

  func authorityRoot(_ handle: String) throws -> P384.Signing.PrivateKey {
    guard case .authorityRoot(let key) = try entry(handle) else {
      throw ConcordCryptoError.wrongKeyKind
    }
    return key
  }

  public func release(_ handle: String) {
    lock.lock()
    defer { lock.unlock() }
    entries.removeValue(forKey: handle)
  }

  public func releaseAll() {
    lock.lock()
    defer { lock.unlock() }
    entries.removeAll()
  }

  public var count: Int {
    lock.lock()
    defer { lock.unlock() }
    return entries.count
  }

  private func entry(_ handle: String) throws -> Entry {
    lock.lock()
    defer { lock.unlock() }
    guard let entry = entries[handle] else { throw ConcordCryptoError.unknownHandle }
    return entry
  }
}

/// The operations JavaScript can call, in base64 and handles. Shared by the React Native
/// module and the tests, so the tests exercise the same surface the app uses.
public struct ConcordCryptoService {
  public let store: ConcordKeyStore
  public let keychain: ConcordKeychain
  public let attachments: ConcordAttachmentFiles

  public init(
    store: ConcordKeyStore = ConcordKeyStore(), keychain: ConcordKeychain = ConcordKeychain(),
    attachments: ConcordAttachmentFiles = ConcordAttachmentFiles()
  ) {
    self.store = store
    self.keychain = keychain
    self.attachments = attachments
  }

  // MARK: Attachments

  /// Decrypts a downloaded attachment with a channel key handle; returns its file URL and size.
  public func decryptAttachment(id: String, channelKeyHandle: String, fileExtension: String) throws
    -> [String: Any]
  {
    try attachments.decrypt(
      id: id, key: try store.channelKey(channelKeyHandle), fileExtension: fileExtension)
  }

  public func decryptAttachmentV4(
    id: String, channelKeyHandle: String, fileExtension: String,
    baseContext: ConcordNonmediaV1.AttachmentV4Base
  ) throws -> [String: Any] {
    try attachments.decryptV4(
      id: id, key: try store.channelKey(channelKeyHandle), fileExtension: fileExtension,
      baseContext: baseContext)
  }

  public func encryptAttachmentChunk(
    uploadId: String, chunkIndex: UInt32, channelKeyHandle: String
  ) throws -> [String: Any] {
    try attachments.encryptUploadChunk(
      uploadId: uploadId, chunkIndex: chunkIndex, key: try store.channelKey(channelKeyHandle))
  }

  // MARK: Identity (backward-compatible + preferences bundle)

  /// Legacy login signature: derive Argon2id key, unwrap identity, keep only private handle.
  public func unlockIdentity(password: String, saltBase64: String, wrappedPrivateKeyBase64: String)
    throws -> String
  {
    let wrappingKey = try ConcordCrypto.deriveArgon2id(
      password: password, salt: try decode(saltBase64))
    let privateKey = try ConcordCrypto.unwrapPrivateKey(
      try decode(wrappedPrivateKeyBase64), wrappingKey: wrappingKey)
    return store.add(.rsaPrivate(privateKey))
  }

  /// Parity login: supports 'argon2id' and legacy 'pbkdf2' (600k), fail-atomic: unwrap RSA first,
  /// then derive preferences key handle and return both with canonical SPKI.
  public func unlockIdentityWithPreferences(
    password: String, saltBase64: String, wrappedPrivateKeyBase64: String, keyDerivationAlg: String
  ) throws -> [String: String] {
    let salt = try decode(saltBase64)
    let wrapped = try decode(wrappedPrivateKeyBase64)
    let wrappingKey: SymmetricKey
    let prefsKey: SymmetricKey
    switch keyDerivationAlg {
    case "argon2id":
      wrappingKey = try ConcordCrypto.deriveArgon2id(password: password, salt: salt)
    case "pbkdf2":
      wrappingKey = try ConcordCrypto.derivePBKDF2(password: password, salt: salt)
    default:
      throw ConcordCryptoError.invalidInput
    }
    let privateKey = try ConcordCrypto.unwrapPrivateKey(wrapped, wrappingKey: wrappingKey)
    let spki = try ConcordCrypto.spki(privateKey: privateKey)
    switch keyDerivationAlg {
    case "argon2id":
      prefsKey = try ConcordCrypto.derivePreferencesKeyArgon2id(password: password, salt: salt)
    case "pbkdf2":
      prefsKey = try ConcordCrypto.derivePreferencesKeyPBKDF2(password: password, salt: salt)
    default:
      throw ConcordCryptoError.invalidInput
    }
    return [
      "privateKeyHandle": store.add(.rsaPrivate(privateKey)),
      "preferencesKeyHandle": store.add(.preferencesKey(prefsKey)),
      "publicKeySpkiBase64": spki.base64EncodedString(),
    ]
  }

  /// Registration (backward-compatible).
  public func createIdentity(password: String) throws -> [String: String] {
    let salt = try ConcordCrypto.randomBytes(16)
    let wrappingKey = try ConcordCrypto.deriveArgon2id(password: password, salt: salt)
    let pair = try ConcordCrypto.generateRSAKeyPair()
    let spki = try ConcordCrypto.spki(publicKey: pair.publicKey)
    let wrapped = try ConcordCrypto.wrapPrivateKey(pair.privateKey, wrappingKey: wrappingKey)
    return [
      "privateKeyHandle": store.add(.rsaPrivate(pair.privateKey)),
      "publicKeySpkiBase64": spki.base64EncodedString(),
      "wrappedPrivateKeyBase64": wrapped.base64EncodedString(),
      "keyDerivationSalt": salt.base64EncodedString(),
      "keyDerivationAlg": "argon2id",
    ]
  }

  public func publicKeySpki(privateKeyHandle: String) throws -> String {
    try ConcordCrypto.spki(privateKey: try store.rsaPrivate(privateKeyHandle)).base64EncodedString()
  }

  /// Face ID / Touch ID persistence of an unlocked identity; see ConcordKeychain.
  public func persistIdentity(privateKeyHandle: String, account: String) throws {
    try keychain.save(try store.rsaPrivate(privateKeyHandle), account: account)
  }

  public func persistIdentityWithPreferences(
    privateKeyHandle: String, preferencesKeyHandle: String?, account: String
  ) throws {
    let privateKey = try store.rsaPrivate(privateKeyHandle)
    let prefsKey = try preferencesKeyHandle.map { try store.preferencesKey($0) }
    try keychain.saveBundle(privateKey, preferencesKey: prefsKey, account: account)
  }

  public func loadIdentity(account: String, reason: String, allowUI: Bool) throws -> String {
    store.add(.rsaPrivate(try keychain.load(account: account, reason: reason, allowUI: allowUI)))
  }

  public func loadIdentityWithPreferences(account: String, reason: String, allowUI: Bool) throws
    -> [String: Any]
  {
    let bundle = try keychain.loadBundle(account: account, reason: reason, allowUI: allowUI)
    let spki = try ConcordCrypto.spki(privateKey: bundle.privateKey)
    let prefsHandle: Any = bundle.preferencesKey.map { store.add(.preferencesKey($0)) } ?? NSNull()
    return [
      "privateKeyHandle": store.add(.rsaPrivate(bundle.privateKey)),
      "preferencesKeyHandle": prefsHandle,
      "publicKeySpkiBase64": spki.base64EncodedString(),
    ]
  }

  // MARK: Channel keys & legacy messages/blobs

  public func generateChannelKey() -> String {
    store.add(.channelKey(SymmetricKey(size: .bits256)))
  }

  public func unwrapChannelKey(wrappedKeyBase64: String, privateKeyHandle: String) throws -> String {
    let key = try ConcordCrypto.unwrapChannelKey(
      try decode(wrappedKeyBase64), privateKey: try store.rsaPrivate(privateKeyHandle))
    return store.add(.channelKey(key))
  }

  public func wrapChannelKey(channelKeyHandle: String, publicKeySpkiBase64: String) throws -> String {
    let publicKey = try ConcordCrypto.publicKey(spki: try decode(publicKeySpkiBase64))
    return try ConcordCrypto.wrapChannelKey(
      try store.channelKey(channelKeyHandle), publicKey: publicKey
    ).base64EncodedString()
  }

  public func encryptMessage(_ plaintext: String, channelKeyHandle: String) throws -> String {
    try ConcordCrypto.encryptMessage(plaintext, channelKey: try store.channelKey(channelKeyHandle))
      .base64EncodedString()
  }

  public func decryptMessage(_ ciphertextBase64: String, channelKeyHandle: String) throws -> String {
    try ConcordCrypto.decryptMessage(
      try decode(ciphertextBase64), channelKey: try store.channelKey(channelKeyHandle))
  }

  public func encryptBlob(_ plaintextJson: String, preferencesKeyHandle: String) throws -> String {
    try ConcordCrypto.encryptBlob(
      plaintextJson, preferencesKey: try store.preferencesKey(preferencesKeyHandle)
    ).base64EncodedString()
  }

  public func decryptBlob(_ ciphertextBase64: String, preferencesKeyHandle: String) throws -> String {
    try ConcordCrypto.decryptBlob(
      try decode(ciphertextBase64), preferencesKey: try store.preferencesKey(preferencesKeyHandle))
  }

  // MARK: ADR-0051 v1 (Dormant readers & credential primitives)

  public func parseCredentialDescriptor(authenticatedRealm: String, descriptorUtf8: String) throws
    -> [String: Any]
  {
    let d = try ConcordNonmediaV1.parseCredentialDescriptor(
      Data(descriptorUtf8.utf8), authenticatedRealm: authenticatedRealm)
    return [
      "realm": d.realm,
      "subjectBase64": d.subjectBase64,
      "generation": NSNumber(value: d.generation),
      "saltBase64": d.saltBase64,
      "mKib": NSNumber(value: d.mKib),
      "t": NSNumber(value: d.t),
      "p": NSNumber(value: d.p),
    ]
  }

  public func channelKeyCapsuleLabel(fields: [Any]) throws -> String {
    try ConcordNonmediaV1.encodeContext(tag: "channel-key-capsule-v1", fields: fields)
      .base64EncodedString()
  }

  public func deriveSplitCredential(
    password: String, descriptorUtf8: String, authenticatedRealm: String
  ) throws -> [String: String] {
    let descriptor = try ConcordNonmediaV1.parseCredentialDescriptor(
      Data(descriptorUtf8.utf8), authenticatedRealm: authenticatedRealm)
    let derived = try ConcordNonmediaV1.deriveSplitCredential(
      password: password, descriptor: descriptor)
    return [
      "authProofBase64Url": derived.authProofBase64Url,
      "wrapKeyHandle": store.add(.splitWrapKey(derived.wrapKey)),
      "preferencesKeyHandle": store.add(.preferencesKey(derived.preferencesKey)),
    ]
  }

  public func computeLegacyLoginProof(
    password: String, mKib: Int64, t: Int64, p: Int64, legacySaltBase64: String, realm: String,
    subjectBase64: String, emailUtf8: String, nonceBase64: String
  ) throws -> String {
    let proof = try ConcordNonmediaV1.computeLegacyLoginProof(
      password: password, mKib: mKib, t: t, p: p,
      legacySalt: try ConcordCrypto.decodeCanonicalBase64(legacySaltBase64, expectedLength: 16),
      realm: realm,
      subject: try ConcordCrypto.decodeCanonicalBase64(subjectBase64, expectedLength: 32),
      emailUtf8: Data(emailUtf8.utf8),
      nonce: try ConcordCrypto.decodeCanonicalBase64(nonceBase64, expectedLength: 32))
    return proof.base64EncodedString()
  }

  public func openUpgradeChallenge(
    challengeCiphertextBase64: String, ticketBase64: String, privateKeyHandle: String
  ) throws -> String {
    let secret = try ConcordNonmediaV1.openUpgradeChallenge(
      challengeCiphertext: try ConcordCrypto.decodeCanonicalBase64(challengeCiphertextBase64),
      ticket: try ConcordCrypto.decodeCanonicalBase64(ticketBase64, expectedLength: 32),
      privateKey: try store.rsaPrivate(privateKeyHandle))
    return store.add(.upgradeSecret(secret))
  }

  public func computeUpgradeProof(
    upgradeSecretHandle: String, ticketBase64: String, submissionFieldsUtf8: [String]
  ) throws -> String {
    let secret = try store.takeUpgradeSecret(upgradeSecretHandle)
    let ticket = try ConcordCrypto.decodeCanonicalBase64(ticketBase64, expectedLength: 32)
    let proof = try ConcordNonmediaV1.computeUpgradeProof(
      secret: secret, ticket: ticket, submissionFields: submissionFieldsUtf8.map { Data($0.utf8) })
    return proof.base64EncodedString()
  }

  public func rewrapIdentityWithSplitWrapKey(privateKeyHandle: String, wrapKeyHandle: String) throws
    -> String
  {
    try ConcordCrypto.wrapPrivateKey(
      try store.rsaPrivate(privateKeyHandle), wrappingKey: try store.splitWrapKey(wrapKeyHandle)
    ).base64EncodedString()
  }

  /// A new account key without a wrap: the caller wraps it under a split credential.
  public func createIdentityKey() throws -> [String: String] {
    try identity(try ConcordCrypto.generateRSAKeyPair().privateKey)
  }

  /// Opens an account key that `rewrapIdentityWithSplitWrapKey` wrapped.
  public func unwrapIdentityWithSplitWrapKey(
    wrappedPrivateKeyBase64: String, wrapKeyHandle: String
  ) throws -> [String: String] {
    try identity(
      try ConcordCrypto.unwrapPrivateKey(
        try decode(wrappedPrivateKeyBase64), wrappingKey: try store.splitWrapKey(wrapKeyHandle)))
  }

  private func identity(_ privateKey: SecKey) throws -> [String: String] {
    let spki = try ConcordCrypto.spki(privateKey: privateKey)
    return [
      "privateKeyHandle": store.add(.rsaPrivate(privateKey)),
      "publicKeySpkiBase64": spki.base64EncodedString(),
    ]
  }

  /// Moves a document to another preferences key, byte for byte: it is never read as text.
  public func reencryptBlob(
    ciphertextBase64: String, fromKeyHandle: String, toKeyHandle: String
  ) throws -> String {
    var plaintext = try ConcordCrypto.open(
      try decode(ciphertextBase64), key: try store.preferencesKey(fromKeyHandle))
    defer { plaintext.resetBytes(in: 0..<plaintext.count) }
    return try ConcordCrypto.seal(plaintext, key: try store.preferencesKey(toKeyHandle))
      .base64EncodedString()
  }

  public func randomBytes(count: Int) throws -> String {
    guard (16...32).contains(count) else { throw ConcordCryptoError.invalidInput }
    return try ConcordCrypto.randomBytes(count).base64EncodedString()
  }

  public func decryptMessageV1(envelope: String, channelKeyHandle: String, fields: [Any]) throws
    -> String
  {
    let plaintext = try ConcordNonmediaV1.openTextEnvelope(
      format: "m1", envelope: envelope, key: try store.channelKey(channelKeyHandle),
      expectedTag: "message-v1", expectedFields: fields)
    guard let text = String(data: plaintext, encoding: .utf8) else {
      throw ConcordCryptoError.invalidInput
    }
    return text
  }

  public func decryptBlobV1(envelope: String, preferencesKeyHandle: String, fields: [Any]) throws
    -> String
  {
    let plaintext = try ConcordNonmediaV1.openTextEnvelope(
      format: "b1", envelope: envelope, key: try store.preferencesKey(preferencesKeyHandle),
      expectedTag: "blob-v1", expectedFields: fields)
    guard let text = String(data: plaintext, encoding: .utf8) else {
      throw ConcordCryptoError.invalidInput
    }
    return text
  }

  public func unwrapIdentityV1(envelope: String, wrapKeyHandle: String, fields: [Any]) throws
    -> [String: String]
  {
    var pkcs8 = try ConcordNonmediaV1.openTextEnvelope(
      format: "ek1", envelope: envelope, key: try store.splitWrapKey(wrapKeyHandle),
      expectedTag: "account-ek-wrap-v1", expectedFields: fields)
    defer { pkcs8.resetBytes(in: 0..<pkcs8.count) }
    let privateKey = try ConcordCrypto.privateKey(pkcs8: pkcs8)
    let spki = try ConcordCrypto.spki(privateKey: privateKey)
    return [
      "privateKeyHandle": store.add(.rsaPrivate(privateKey)),
      "publicKeySpkiBase64": spki.base64EncodedString(),
    ]
  }

  public func unwrapRecoveryKeysV1(
    privateEnvelope: String, privateFields: [Any], prefsEnvelope: String?, prefsFields: [Any]?,
    privateSaltBase64: String, prefsSaltBase64: String?, recoveryKeyBase58: String
  ) throws -> [String: Any] {
    var recoveryBytes = try ConcordRecovery.parseRecoveryKey(recoveryKeyBase58)
    defer { recoveryBytes.resetBytes(in: 0..<recoveryBytes.count) }
    let privSalt = try ConcordCrypto.decodeCanonicalBase64(privateSaltBase64, expectedLength: 16)
    let privWrapKey = try ConcordCrypto.deriveArgon2idRaw(secret: recoveryBytes, salt: privSalt)
    var pkcs8 = try ConcordNonmediaV1.openTextEnvelope(
      format: "rw1-private", envelope: privateEnvelope, key: privWrapKey,
      expectedTag: "recovery-wrap-v1", expectedFields: privateFields)
    defer { pkcs8.resetBytes(in: 0..<pkcs8.count) }
    let privateKey = try ConcordCrypto.privateKey(pkcs8: pkcs8)
    let spki = try ConcordCrypto.spki(privateKey: privateKey)
    var prefsHandle: Any = NSNull()
    let hasAllPrefs = prefsEnvelope != nil && prefsFields != nil && prefsSaltBase64 != nil
    let hasAnyPrefs = prefsEnvelope != nil || prefsFields != nil || prefsSaltBase64 != nil
    guard hasAllPrefs || !hasAnyPrefs else { throw ConcordCryptoError.invalidInput }
    if let prefsEnvelope, let prefsFields, let prefsSaltBase64 {
      let prefsSalt = try ConcordCrypto.decodeCanonicalBase64(prefsSaltBase64, expectedLength: 16)
      let prefsWrapKey = try ConcordCrypto.deriveArgon2idRaw(secret: recoveryBytes, salt: prefsSalt)
      var rawPrefs = try ConcordNonmediaV1.openTextEnvelope(
        format: "rw1-preferences", envelope: prefsEnvelope, key: prefsWrapKey,
        expectedTag: "recovery-prefs-wrap-v1", expectedFields: prefsFields)
      defer { rawPrefs.resetBytes(in: 0..<rawPrefs.count) }
      guard rawPrefs.count == ConcordCrypto.keyLength else { throw ConcordCryptoError.invalidInput }
      prefsHandle = store.add(.preferencesKey(SymmetricKey(data: rawPrefs)))
    }
    return [
      "privateKeyHandle": store.add(.rsaPrivate(privateKey)),
      "preferencesKeyHandle": prefsHandle,
      "publicKeySpkiBase64": spki.base64EncodedString(),
    ]
  }

  // MARK: Recovery Key & Trusted Device Recovery v2

  public func generateRecoveryKey() throws -> String {
    try ConcordRecovery.generateRecoveryKey()
  }

  public func wrapKeysWithRecoveryKey(
    privateKeyHandle: String, preferencesKeyHandle: String?, recoveryKeyBase58: String
  ) throws -> [String: Any] {
    let privateKey = try store.rsaPrivate(privateKeyHandle)
    let prefsKey = try preferencesKeyHandle.map { try store.preferencesKey($0) }
    let wrapped = try ConcordRecovery.wrapKeysWithRecoveryKey(
      privateKey: privateKey, preferencesKey: prefsKey, recoveryKeyBase58: recoveryKeyBase58)
    return [
      "wrappedPrivateKeyBase64": wrapped.wrappedPrivateKey.base64EncodedString(),
      "privateKeySaltBase64": wrapped.privateKeySalt.base64EncodedString(),
      "wrappedPreferencesKeyBase64": wrapped.wrappedPreferencesKey?.base64EncodedString() ?? NSNull(),
      "preferencesKeySaltBase64": wrapped.preferencesKeySalt?.base64EncodedString() ?? NSNull(),
    ]
  }

  public func unwrapKeysWithRecoveryKey(
    wrappedPrivateKeyBase64: String, privateKeySaltBase64: String,
    wrappedPreferencesKeyBase64: String?, preferencesKeySaltBase64: String?,
    recoveryKeyBase58: String
  ) throws -> [String: Any] {
    let result = try ConcordRecovery.unwrapKeysWithRecoveryKey(
      wrappedPrivateKey: try decode(wrappedPrivateKeyBase64),
      privateKeySalt: try decode(privateKeySaltBase64),
      wrappedPreferencesKey: try wrappedPreferencesKeyBase64.map { try decode($0) },
      preferencesKeySalt: try preferencesKeySaltBase64.map { try decode($0) },
      recoveryKeyBase58: recoveryKeyBase58)
    let prefsHandle: Any = result.preferencesKey.map { store.add(.preferencesKey($0)) } ?? NSNull()
    return [
      "privateKeyHandle": store.add(.rsaPrivate(result.privateKey)),
      "preferencesKeyHandle": prefsHandle,
      "publicKeySpkiBase64": result.spki.base64EncodedString(),
    ]
  }

  public func sha256Base64(_ utf8Text: String) -> String {
    Data(SHA256.hash(data: Data(utf8Text.utf8))).base64EncodedString()
  }

  public func generateDeviceRecoveryKeyPair() throws -> [String: String] {
    let pair = try ConcordRecovery.generateP384KeyPair()
    return [
      "privateKeyHandle": store.add(.p384Private(pair.privateKey)),
      "publicKeyBase64": pair.publicKeyX963.base64EncodedString(),
      "nonceBase64": pair.nonce.base64EncodedString(),
    ]
  }

  public func deriveDeviceRecoverySession(
    privateKeyHandle: String, peerPublicKeyBase64: String, canonicalTranscriptUtf8: String
  ) throws -> [String: String] {
    let privateKey = try store.p384Private(privateKeyHandle)
    let peerPub = try ConcordCrypto.decodeCanonicalBase64(peerPublicKeyBase64, expectedLength: 97)
    let session = try ConcordRecovery.deriveTdrSession(
      privateKey: privateKey, peerPublicKeyX963: peerPub,
      canonicalTranscript: Data(canonicalTranscriptUtf8.utf8))
    return [
      "sessionKeyHandle": store.add(.tdrSessionKey(session.encryptionKey)),
      "transcriptHashBase64": session.transcriptHash.base64EncodedString(),
      "fingerprint": session.fingerprint,
    ]
  }

  public func encryptDeviceRecoveryApproval(
    sessionKeyHandle: String, privateKeyHandle: String, transcriptHashBase64: String
  ) throws -> String {
    let sessionKey = try store.takeTdrSessionKey(sessionKeyHandle)
    let privateKey = try store.rsaPrivate(privateKeyHandle)
    let hash = try ConcordCrypto.decodeCanonicalBase64(transcriptHashBase64, expectedLength: 32)
    var pkcs8 = try ConcordCrypto.pkcs8(privateKey: privateKey)
    defer { pkcs8.resetBytes(in: 0..<pkcs8.count) }
    return try ConcordRecovery.encryptTdrApproval(
      pkcs8: pkcs8, sessionKey: sessionKey, transcriptHash: hash
    ).base64EncodedString()
  }

  public func decryptDeviceRecoveryApproval(
    sessionKeyHandle: String, payloadBase64: String, transcriptHashBase64: String
  ) throws -> [String: String] {
    guard payloadBase64.count <= ConcordRecovery.tdrMaxPayloadChars else {
      throw ConcordCryptoError.invalidInput
    }
    let sessionKey = try store.takeTdrSessionKey(sessionKeyHandle)
    let payload = try ConcordCrypto.decodeCanonicalBase64(payloadBase64)
    let hash = try ConcordCrypto.decodeCanonicalBase64(transcriptHashBase64, expectedLength: 32)
    var pkcs8 = try ConcordRecovery.decryptTdrApproval(
      envelope: payload, sessionKey: sessionKey, transcriptHash: hash)
    defer { pkcs8.resetBytes(in: 0..<pkcs8.count) }
    let privateKey = try ConcordCrypto.privateKey(pkcs8: pkcs8)
    let spki = try ConcordCrypto.spki(privateKey: privateKey)
    return [
      "privateKeyHandle": store.add(.rsaPrivate(privateKey)),
      "publicKeySpkiBase64": spki.base64EncodedString(),
    ]
  }

  public func sha384Base64(_ dataBase64: String) throws -> String {
    let data = try ConcordAuthorityCrypto.decodeCanonicalBase64(dataBase64, allowEmpty: true)
    return ConcordAuthorityCrypto.sha384(data).base64EncodedString()
  }

  public func sha512Base64(_ dataBase64: String) throws -> String {
    let data = try ConcordAuthorityCrypto.decodeCanonicalBase64(dataBase64, allowEmpty: true)
    return ConcordAuthorityCrypto.sha512(data).base64EncodedString()
  }

  public func validateRsa4096EkSpki(_ spkiBase64: String) throws -> Bool {
    let spki = try ConcordAuthorityCrypto.decodeCanonicalBase64(spkiBase64)
    return ConcordAuthorityCrypto.validateRsa4096EkSpki(spki)
  }

  public func p384TlsPin(_ pointBase64: String) throws -> String {
    let point = try ConcordAuthorityCrypto.decodeCanonicalBase64(pointBase64)
    return try ConcordAuthorityCrypto.p384TlsPin(point).base64EncodedString()
  }

  public func verifyP384Signature(
    pointBase64: String, messageBase64: String, signatureBase64: String
  ) throws -> Bool {
    let point = try ConcordAuthorityCrypto.decodeCanonicalBase64(pointBase64)
    let message = try ConcordAuthorityCrypto.decodeCanonicalBase64(messageBase64, allowEmpty: true)
    let sig = try ConcordAuthorityCrypto.decodeCanonicalBase64(signatureBase64)
    return ConcordAuthorityCrypto.verifyP384Signature(point: point, message: message, signature: sig)
  }

  public func signRsaPssSha256(privateKeyHandle: String, messageBase64: String) throws -> String {
    let privateKey = try store.rsaPrivate(privateKeyHandle)
    let message = try ConcordAuthorityCrypto.decodeCanonicalBase64(messageBase64, allowEmpty: true)
    let signature = try ConcordAuthorityCrypto.signRsaPssSha256(
      privateKey: privateKey, message: message)
    return signature.base64EncodedString()
  }

  public func verifyRsaPssSha256(
    spkiBase64: String, messageBase64: String, signatureBase64: String
  ) throws -> Bool {
    let spki = try ConcordAuthorityCrypto.decodeCanonicalBase64(spkiBase64)
    let message = try ConcordAuthorityCrypto.decodeCanonicalBase64(messageBase64, allowEmpty: true)
    let sig = try ConcordAuthorityCrypto.decodeCanonicalBase64(signatureBase64)
    return ConcordAuthorityCrypto.verifyRsaPssSha256(spki: spki, message: message, signature: sig)
  }

  public func generateAuthorityDkxKeyPair() -> [String: String] {
    let key = P384.KeyAgreement.PrivateKey()
    return [
      "privateKeyHandle": store.add(.authorityDkx(key)),
      "publicKeyBase64": key.publicKey.x963Representation.base64EncodedString(),
    ]
  }

  public func openDeviceWrap(
    dkxPrivateKeyHandle: String,
    realmId: String,
    accountId: String,
    recipientDeviceId: String,
    deviceEntryDigestBase64: String,
    epkBase64: String,
    nonceBase64: String,
    ciphertextBase64: String,
    expectRoot: Bool,
    expectedRootPointBase64: String?,
    expectedEkSpkiBase64: String
  ) throws -> [String: Any] {
    let dkx = try store.authorityDkx(dkxPrivateKeyHandle)
    let digest = try ConcordAuthorityCrypto.decodeCanonicalBase64(deviceEntryDigestBase64)
    let epk = try ConcordAuthorityCrypto.decodeCanonicalBase64(epkBase64)
    let nonce = try ConcordAuthorityCrypto.decodeCanonicalBase64(nonceBase64)
    let ct = try ConcordAuthorityCrypto.decodeCanonicalBase64(ciphertextBase64)
    let expectedRoot: Data?
    if let rootB64 = expectedRootPointBase64, !rootB64.isEmpty {
      expectedRoot = try ConcordAuthorityCrypto.decodeCanonicalBase64(rootB64)
    } else {
      expectedRoot = nil
    }
    let expectedEk = try ConcordAuthorityCrypto.decodeCanonicalBase64(expectedEkSpkiBase64)
    let opened = try ConcordAuthorityCrypto.openWrapAndVerify(
      dkxPrivateKey: dkx,
      realmId: realmId,
      accountId: accountId,
      recipientDeviceId: recipientDeviceId,
      deviceEntryDigest: digest,
      epk: epk,
      nonce: nonce,
      ciphertext: ct,
      expectRoot: expectRoot,
      expectedRootPoint: expectedRoot,
      expectedEkSpki: expectedEk
    )
    let ekHandle = store.add(.rsaPrivate(opened.ekPrivateKey))
    let rootHandle: Any = opened.rootPrivateKey.map { store.add(.authorityRoot($0)) } ?? NSNull()
    return [
      "ekPrivateKeyHandle": ekHandle,
      "rootPrivateKeyHandle": rootHandle,
    ]
  }

  public func sealDeviceWrap(
    realmId: String,
    accountId: String,
    recipientDeviceId: String,
    recipientDkxBase64: String,
    deviceEntryDigestBase64: String,
    ekPrivateKeyHandle: String,
    rootPrivateKeyHandle: String?
  ) throws -> [String: String] {
    let recipientDkx = try ConcordAuthorityCrypto.decodeCanonicalBase64(recipientDkxBase64)
    let digest = try ConcordAuthorityCrypto.decodeCanonicalBase64(deviceEntryDigestBase64)
    let ekPriv = try store.rsaPrivate(ekPrivateKeyHandle)
    var ekPkcs8 = try ConcordCrypto.pkcs8(privateKey: ekPriv)
    defer { ekPkcs8.resetBytes(in: 0..<ekPkcs8.count) }
    var rootPkcs8 = Data()
    if let rh = rootPrivateKeyHandle, !rh.isEmpty {
      let rootPriv = try store.authorityRoot(rh)
      rootPkcs8 = ConcordAuthorityCrypto.encodeCanonicalP384Pkcs8(rootPriv)
    }
    defer { rootPkcs8.resetBytes(in: 0..<rootPkcs8.count) }
    let eph = P384.KeyAgreement.PrivateKey()
    let nonce = try ConcordCrypto.randomBytes(ConcordAuthorityCrypto.wrapNonceLength)
    let sealed = try ConcordAuthorityCrypto.sealWrapDeterministic(
      ephemeralKey: eph,
      nonce: nonce,
      realmId: realmId,
      accountId: accountId,
      recipientDeviceId: recipientDeviceId,
      recipientDkx: recipientDkx,
      deviceEntryDigest: digest,
      rootPkcs8: rootPkcs8,
      ekPkcs8: ekPkcs8
    )
    return [
      "epkBase64": sealed.epk.base64EncodedString(),
      "nonceBase64": sealed.nonce.base64EncodedString(),
      "ciphertextBase64": sealed.ciphertext.base64EncodedString(),
    ]
  }

  private func decode(_ base64: String) throws -> Data {
    guard let data = Data(base64Encoded: base64) else { throw ConcordCryptoError.invalidInput }
    return data
  }
}

/// Attachment files: downloaded ciphertext, decrypted plaintext, and chunked upload staging in
/// one cache folder that is emptied at sign-out and at every launch. Ciphertext never reaches
/// JavaScript, and plaintext only as a file URL. Files are NSFileProtectionComplete.
public final class ConcordAttachmentFiles {
  private struct PreparedUpload {
    let srcFile: URL
    let partFile: URL
    var partId: String?
    var header: ConcordAttachment.Header
    let plaintextBytes: Int64
    let ciphertextBytes: Int64
  }

  public let directory: URL
  public var uploadsDirectory: URL { directory.appendingPathComponent("uploads", isDirectory: true) }
  private let configuration: URLSessionConfiguration
  private let lock = NSLock()
  private var running: URLSessionTask?
  private var runningUpload: URLSessionTask?
  private var uploads: [String: PreparedUpload] = [:]

  public init(
    directory: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("concord-attachments", isDirectory: true),
    configuration: URLSessionConfiguration = .ephemeral
  ) {
    self.directory = directory
    configuration.urlCache = nil
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.timeoutIntervalForResource = 30 * 60
    self.configuration = configuration
  }

  // MARK: Download & Decrypt

  public func download(url: String, headers: [String: String], maxBytes: Int64) throws
    -> [String: Any]
  {
    guard let target = URL(string: url), target.scheme == "https", target.host?.isEmpty == false,
      target.user == nil, target.password == nil, maxBytes > 0
    else { throw ConcordCryptoError.invalidInput }
    try prepare()
    let id = UUID().uuidString
    let file = directory.appendingPathComponent("\(id).enc")
    guard
      FileManager.default.createFile(
        atPath: file.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete])
    else { throw ConcordCryptoError.network }
    var request = URLRequest(url: target)
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    let download = Download(handle: try FileHandle(forWritingTo: file), limit: maxBytes)
    let session = URLSession(configuration: configuration, delegate: download, delegateQueue: nil)
    let task = session.dataTask(with: request)
    lock.lock()
    running = task
    lock.unlock()
    task.resume()
    session.finishTasksAndInvalidate()
    download.done.wait()
    lock.lock()
    running = nil
    lock.unlock()
    try? download.handle.close()
    guard download.failure == nil, let response = download.response else {
      try? FileManager.default.removeItem(at: file)
      throw download.failure ?? ConcordCryptoError.network
    }
    return [
      "id": id,
      "size": NSNumber(value: download.written),
      "mimeType": response.value(forHTTPHeaderField: "X-File-Mime-Type") ?? NSNull(),
      "keyVersion": response.value(forHTTPHeaderField: "X-File-Key-Version") ?? NSNull(),
    ]
  }

  public func decrypt(id: String, key: SymmetricKey, fileExtension: String) throws -> [String: Any] {
    guard UUID(uuidString: id)?.uuidString == id,
      fileExtension.range(of: "^[a-z0-9]{1,8}\\z", options: .regularExpression) != nil
    else { throw ConcordCryptoError.invalidInput }
    let input = directory.appendingPathComponent("\(id).enc")
    defer { try? FileManager.default.removeItem(at: input) }
    guard FileManager.default.fileExists(atPath: input.path) else {
      throw ConcordCryptoError.notFound
    }
    let output = directory.appendingPathComponent("\(id).\(fileExtension)")
    try ConcordAttachment.decrypt(at: input, to: output, key: key)
    guard let size = try FileManager.default.attributesOfItem(atPath: output.path)[.size] as? NSNumber
    else { throw ConcordCryptoError.notFound }
    return ["uri": output.absoluteString, "size": size]
  }

  public func decryptV4(
    id: String, key: SymmetricKey, fileExtension: String,
    baseContext: ConcordNonmediaV1.AttachmentV4Base
  ) throws -> [String: Any] {
    guard UUID(uuidString: id)?.uuidString == id,
      fileExtension.range(of: "^[a-z0-9]{1,8}\\z", options: .regularExpression) != nil
    else { throw ConcordCryptoError.invalidInput }
    let input = directory.appendingPathComponent("\(id).enc")
    defer { try? FileManager.default.removeItem(at: input) }
    guard FileManager.default.fileExists(atPath: input.path) else {
      throw ConcordCryptoError.notFound
    }
    let output = directory.appendingPathComponent("\(id).\(fileExtension)")
    try ConcordAttachment.decryptV4(at: input, to: output, key: key, baseContext: baseContext)
    guard let size = try FileManager.default.attributesOfItem(atPath: output.path)[.size] as? NSNumber
    else { throw ConcordCryptoError.notFound }
    return ["uri": output.absoluteString, "size": size]
  }

  // MARK: Streaming Chunked Upload Staging

  public func prepareUpload(sourceUri: String, envelopeVersion: UInt8, maxPlaintextBytes: Int64)
    throws -> [String: Any]
  {
    guard envelopeVersion == 2 || envelopeVersion == 3 else {
      throw ConcordCryptoError.unsupportedFormat
    }
    guard maxPlaintextBytes >= 1, let sourceURL = URL(string: sourceUri), sourceURL.isFileURL else {
      throw ConcordCryptoError.invalidInput
    }
    let stdSource = sourceURL.resolvingSymlinksInPath().standardizedFileURL
    // Refuse app private crypto/cache/library paths (resolving symlinks first).
    let privateRoots: [URL] = [
      directory.resolvingSymlinksInPath().standardizedFileURL,
      FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first?
        .resolvingSymlinksInPath().standardizedFileURL,
      FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
        .resolvingSymlinksInPath().standardizedFileURL,
    ].compactMap { $0 }
    if privateRoots.contains(where: { stdSource.path == $0.path || stdSource.path.hasPrefix($0.path + "/") }) {
      throw ConcordCryptoError.invalidInput
    }
    try prepareUploadsDir()
    let uploadId = UUID().uuidString
    let srcFile = uploadsDirectory.appendingPathComponent("\(uploadId).src")
    let partFile = uploadsDirectory.appendingPathComponent("\(uploadId).part")
    let accessed = sourceURL.startAccessingSecurityScopedResource()
    defer { if accessed { sourceURL.stopAccessingSecurityScopedResource() } }
    guard FileManager.default.fileExists(atPath: stdSource.path) else {
      throw ConcordCryptoError.notFound
    }
    guard
      FileManager.default.createFile(
        atPath: srcFile.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete])
    else { throw ConcordCryptoError.invalidInput }
    var copied: Int64 = 0
    var finished = false
    defer { if !finished { try? FileManager.default.removeItem(at: srcFile) } }
    let reader = try FileHandle(forReadingFrom: stdSource)
    defer { try? reader.close() }
    let writer = try FileHandle(forWritingTo: srcFile)
    defer { try? writer.close() }
    while let chunk = try reader.read(upToCount: 64 * 1024), !chunk.isEmpty {
      copied += Int64(chunk.count)
      if copied > maxPlaintextBytes { throw ConcordCryptoError.tooLarge }
      try writer.write(contentsOf: chunk)
    }
    guard copied >= 1 else { throw ConcordCryptoError.invalidInput }
    let header = try ConcordAttachment.makeHeader(version: envelopeVersion, plaintextBytes: copied)
    let ciphertextBytes = try ConcordAttachment.expectedCiphertextLength(
      version: envelopeVersion, plaintextBytes: copied)
    finished = true
    lock.lock()
    uploads[uploadId] = PreparedUpload(
      srcFile: srcFile, partFile: partFile, partId: nil, header: header,
      plaintextBytes: copied, ciphertextBytes: ciphertextBytes)
    lock.unlock()
    return [
      "uploadId": uploadId,
      "envelopeVersion": NSNumber(value: envelopeVersion),
      "plaintextBytes": NSNumber(value: copied),
      "ciphertextBytes": NSNumber(value: ciphertextBytes),
      "chunkSize": NSNumber(value: ConcordAttachment.chunkSize),
      "totalChunks": NSNumber(value: header.totalChunks),
    ]
  }

  public func encryptUploadChunk(uploadId: String, chunkIndex: UInt32, key: SymmetricKey) throws
    -> [String: Any]
  {
    lock.lock()
    guard let entry = uploads[uploadId] else {
      lock.unlock()
      throw ConcordCryptoError.notFound
    }
    lock.unlock()
    let byteLength = try ConcordAttachment.encryptChunk(
      from: entry.srcFile, to: entry.partFile, header: entry.header, chunkIndex: chunkIndex, key: key)
    let partId = UUID().uuidString
    lock.lock()
    guard var current = uploads[uploadId] else {
      lock.unlock()
      try? FileManager.default.removeItem(at: entry.partFile)
      throw ConcordCryptoError.notFound
    }
    current.partId = partId
    uploads[uploadId] = current
    lock.unlock()
    return ["partId": partId, "byteLength": NSNumber(value: byteLength)]
  }

  public func uploadChunk(
    uploadId: String, partId: String, url: String, headers: [String: String]
  ) throws -> [String: Any] {
    guard let target = URL(string: url), target.scheme == "https", target.host?.isEmpty == false,
      target.user == nil, target.password == nil
    else { throw ConcordCryptoError.invalidInput }
    lock.lock()
    guard let entry = uploads[uploadId], entry.partId == partId else {
      lock.unlock()
      throw ConcordCryptoError.notFound
    }
    lock.unlock()
    guard let attrs = try? FileManager.default.attributesOfItem(atPath: entry.partFile.path),
      let byteLength = attrs[.size] as? NSNumber
    else { throw ConcordCryptoError.notFound }
    var request = URLRequest(url: target)
    request.httpMethod = "PUT"
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
    request.setValue(byteLength.stringValue, forHTTPHeaderField: "Content-Length")
    let upload = ChunkUpload()
    let session = URLSession(configuration: configuration, delegate: upload, delegateQueue: nil)
    let task = session.uploadTask(with: request, fromFile: entry.partFile)
    lock.lock()
    runningUpload = task
    lock.unlock()
    task.resume()
    session.finishTasksAndInvalidate()
    upload.done.wait()
    lock.lock()
    runningUpload = nil
    lock.unlock()
    if let err = upload.failure { throw err }
    guard let response = upload.response else { throw ConcordCryptoError.network }
    // Delete .part on HTTP 200; retain on non-200 so JS can refresh auth and retry.
    if response.statusCode == 200 {
      try? FileManager.default.removeItem(at: entry.partFile)
      lock.lock()
      if var current = uploads[uploadId], current.partId == partId {
        current.partId = nil
        uploads[uploadId] = current
      }
      lock.unlock()
    }
    return [
      "status": NSNumber(value: response.statusCode),
      "body": String(decoding: upload.body, as: UTF8.self),
      "retryAfter": response.value(forHTTPHeaderField: "Retry-After") ?? NSNull(),
    ]
  }

  public func resetUpload(uploadId: String) throws {
    let newNonce = try ConcordCrypto.randomBytes(16)
    lock.lock()
    guard var entry = uploads[uploadId] else {
      lock.unlock()
      throw ConcordCryptoError.notFound
    }
    let old = entry.header
    entry.header = ConcordAttachment.Header(
      version: old.version, flags: old.flags, chunkSize: old.chunkSize,
      totalChunks: old.totalChunks, nonce: newNonce)
    entry.partId = nil
    uploads[uploadId] = entry
    let partFile = entry.partFile
    lock.unlock()
    try? FileManager.default.removeItem(at: partFile)
  }

  public func disposeUpload(uploadId: String) {
    lock.lock()
    let entry = uploads.removeValue(forKey: uploadId)
    lock.unlock()
    if let entry {
      try? FileManager.default.removeItem(at: entry.partFile)
      try? FileManager.default.removeItem(at: entry.srcFile)
    }
  }

  // MARK: Plaintext Helpers & Cleanup

  public func readText(uri: String, maxBytes: Int64) throws -> String {
    let file = try plaintext(uri)
    let size = try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber
    guard let size, size.int64Value <= maxBytes else { throw ConcordCryptoError.tooLarge }
    return String(decoding: try Data(contentsOf: file), as: UTF8.self)
  }

  public func clear() {
    lock.lock()
    uploads.removeAll()
    lock.unlock()
    try? FileManager.default.removeItem(at: directory)
  }

  public func cancel() {
    lock.lock()
    running?.cancel()
    runningUpload?.cancel()
    lock.unlock()
  }

  public func imageSize(uri: String) throws -> [String: Any] {
    let source = CGImageSourceCreateWithURL(try plaintext(uri) as CFURL, nil)
    let properties =
      source.flatMap { CGImageSourceCopyPropertiesAtIndex($0, 0, nil) } as? [CFString: Any]
    return [
      "width": properties?[kCGImagePropertyPixelWidth] as? Int ?? 0,
      "height": properties?[kCGImagePropertyPixelHeight] as? Int ?? 0,
    ]
  }

  public func delete(uri: String) throws {
    guard let url = URL(string: uri), url.isFileURL else { throw ConcordCryptoError.invalidInput }
    let file = url.resolvingSymlinksInPath().standardizedFileURL
    let parentPath = file.deletingLastPathComponent().path
    let cacheDirPath = directory.resolvingSymlinksInPath().standardizedFileURL.path
    let pickedDirPath = FileManager.default.temporaryDirectory
      .appendingPathComponent("concord-picked", isDirectory: true)
      .resolvingSymlinksInPath().standardizedFileURL.path
    guard file.pathExtension != "enc",
      parentPath == cacheDirPath || parentPath == pickedDirPath
    else {
      throw ConcordCryptoError.invalidInput
    }
    try? FileManager.default.removeItem(at: file)
  }

  func plaintext(_ uri: String) throws -> URL {
    guard let url = URL(string: uri), url.isFileURL else { throw ConcordCryptoError.invalidInput }
    let file = url.resolvingSymlinksInPath().standardizedFileURL
    guard file.pathExtension != "enc",
      file.deletingLastPathComponent().path == directory.resolvingSymlinksInPath().standardizedFileURL.path
    else {
      throw ConcordCryptoError.invalidInput
    }
    return file
  }

  private func prepare() throws {
    try FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.complete])
  }

  private func prepareUploadsDir() throws {
    try FileManager.default.createDirectory(
      at: uploadsDirectory, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.complete])
  }
}

private final class Download: NSObject, URLSessionDataDelegate {
  let handle: FileHandle
  let limit: Int64
  let done = DispatchSemaphore(value: 0)
  private(set) var written: Int64 = 0
  private(set) var response: HTTPURLResponse?
  private(set) var failure: ConcordCryptoError?

  init(handle: FileHandle, limit: Int64) {
    self.handle = handle
    self.limit = limit
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
      failure = .network
      return completionHandler(.cancel)
    }
    guard http.expectedContentLength <= limit else {
      failure = .tooLarge
      return completionHandler(.cancel)
    }
    self.response = http
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard failure == nil else { return }
    written += Int64(data.count)
    guard written <= limit else {
      failure = .tooLarge
      return dataTask.cancel()
    }
    do {
      try handle.write(contentsOf: data)
    } catch {
      failure = .network
      dataTask.cancel()
    }
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if let urlError = error as? URLError, urlError.code == .cancelled, failure == nil {
      failure = .cancelled
    } else if error != nil, failure == nil {
      failure = .network
    }
    done.signal()
  }
}

private final class ChunkUpload: NSObject, URLSessionDataDelegate {
  static let maxBodyBytes = 16 * 1024
  let done = DispatchSemaphore(value: 0)
  private(set) var response: HTTPURLResponse?
  private(set) var body = Data()
  private(set) var failure: ConcordCryptoError?

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard let http = response as? HTTPURLResponse else {
      failure = .network
      return completionHandler(.cancel)
    }
    self.response = http
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    let remaining = Self.maxBodyBytes - body.count
    if remaining > 0 {
      body.append(data.prefix(remaining))
    }
  }

  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    failure = .network
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    if let urlError = error as? URLError, urlError.code == .cancelled, failure == nil {
      failure = .cancelled
    } else if error != nil, failure == nil {
      failure = .network
    }
    done.signal()
  }
}
