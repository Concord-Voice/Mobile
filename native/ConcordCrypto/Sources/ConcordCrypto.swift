import CommonCrypto
import CoreFoundation
import CryptoKit
import Foundation
import Security

public enum ConcordCryptoError: Error, Equatable {
  case invalidInput
  case keyDerivationFailed
  case authenticationFailed
  case rsaFailure
  case unknownHandle
  case wrongKeyKind
  case notFound
  case userCancelled
  case interactionNotAllowed
  case keychainFailure
  /// Android/iOS parity: hardware-backed storage or signing key is unavailable.
  case noSecureHardware
  /// Android/iOS parity: no strong biometric is enrolled.
  case noBiometrics
  /// An attachment envelope this build cannot read (a newer version, flags or chunk size).
  case unsupportedFormat
  /// An attachment over the size the caller allowed.
  case tooLarge
  /// An attachment download or upload that failed, was refused, redirected or could not be saved.
  case network
  /// Password contained an unpaired UTF-16 surrogate or invalid Unicode scalar.
  case invalidUnicode
  /// ADR-0051 Argon2id parameters differ from the pinned (65536 KiB, 3, 4).
  case weakParameters
  /// ADR-0051 descriptor realm does not match the authenticated realm.
  case wrongRealm
  /// Malformed ADR-0051 context, descriptor, unknown tag, forbidden purpose, or prefix mismatch.
  case invalidContext
  /// P-384 ECDH or hardware P-256 ECDSA failure.
  case ecFailure
  /// Attachment transfer cancelled (sign-out or dispose).
  case cancelled
  /// Authority head rollback refused (monotonic seq/dseq/pin/enrollment invariant).
  case rollbackRefused
  /// Persisted authority head or high-water state failed integrity verification (never deleted).
  case headTampered
}

extension Data {
  var base64URLEncodedWithoutPadding: String {
    base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}

/// Desktop-compatible message crypto, matching client/desktop/src/renderer/utils/crypto/crypto.ts.
/// Every failure throws; no path returns partial output or falls back to another algorithm.
public enum ConcordCrypto {
  static let ivLength = 12
  static let tagLength = 16
  static let keyLength = 32
  static let rsaBits = 4096
  // Argon2id parameters, the same as crypto.ts deriveKeyArgon2id and the server's DefaultParams.
  public static let argon2Iterations: UInt32 = 3
  public static let argon2MemoryKiB: UInt32 = 64 * 1024
  public static let argon2Lanes: UInt32 = 4
  static let argon2MinSaltLength = 8
  // Legacy PBKDF2 parameters (OWASP 2023), unlock only — never for new registrations.
  public static let pbkdf2Iterations: UInt32 = 600_000
  static let preferencesDomainSeparator = Data("concord-preferences-v1".utf8)
  static let oaep = SecKeyAlgorithm.rsaEncryptionOAEPSHA256

  /// Rejects unpaired UTF-16 surrogates before UTF-8 conversion (ADR-0051).
  public static func validateUnicodeScalars(_ value: NSString) throws -> String {
    let length = value.length
    var units = [UInt16](repeating: 0, count: length)
    if length > 0 {
      value.getCharacters(&units, range: NSRange(location: 0, length: length))
    }
    var index = 0
    while index < length {
      let unit = units[index]
      if (0xD800...0xDBFF).contains(unit) {
        guard index + 1 < length, (0xDC00...0xDFFF).contains(units[index + 1]) else {
          throw ConcordCryptoError.invalidUnicode
        }
        index += 2
      } else if (0xDC00...0xDFFF).contains(unit) {
        throw ConcordCryptoError.invalidUnicode
      } else {
        index += 1
      }
    }
    return String(utf16CodeUnits: units, count: length)
  }

  public static func randomBytes(_ count: Int) throws -> Data {
    guard count >= 0 else { throw ConcordCryptoError.invalidInput }
    var data = Data(count: count)
    if count == 0 { return data }
    let status = data.withUnsafeMutableBytes { buffer -> OSStatus in
      guard let base = buffer.baseAddress else { return errSecAllocate }
      return SecRandomCopyBytes(kSecRandomDefault, buffer.count, base)
    }
    guard status == errSecSuccess else { throw ConcordCryptoError.keyDerivationFailed }
    return data
  }

  public static func decodeCanonicalBase64(_ text: String, expectedLength: Int? = nil) throws -> Data {
    guard let data = Data(base64Encoded: text), data.base64EncodedString() == text else {
      throw ConcordCryptoError.invalidInput
    }
    if let expectedLength, data.count != expectedLength {
      throw ConcordCryptoError.invalidInput
    }
    return data
  }

  // MARK: Argon2id

  public static func deriveArgon2idRaw(secret: Data, salt: Data) throws -> SymmetricKey {
    guard salt.count >= argon2MinSaltLength else { throw ConcordCryptoError.invalidInput }
    var output = [UInt8](repeating: 0, count: keyLength)
    defer { output.withUnsafeMutableBytes { _ = memset_s($0.baseAddress, $0.count, 0, $0.count) } }
    var secretBytes = secret.isEmpty ? [UInt8](repeating: 0, count: 1) : [UInt8](secret)
    let secretCount = secret.count
    defer {
      secretBytes.withUnsafeMutableBytes { _ = memset_s($0.baseAddress, $0.count, 0, $0.count) }
    }
    var saltBytes = [UInt8](salt)
    defer {
      saltBytes.withUnsafeMutableBytes { _ = memset_s($0.baseAddress, $0.count, 0, $0.count) }
    }
    let status = secretBytes.withUnsafeBytes { pwd in
      saltBytes.withUnsafeBytes { saltBuf in
        argon2id_hash_raw(
          argon2Iterations, argon2MemoryKiB, argon2Lanes,
          pwd.baseAddress, secretCount, saltBuf.baseAddress, saltBuf.count,
          &output, output.count)
      }
    }
    guard status == ARGON2_OK.rawValue else { throw ConcordCryptoError.keyDerivationFailed }
    return SymmetricKey(data: output)
  }

  public static func deriveArgon2id(password: String, salt: Data) throws -> SymmetricKey {
    var passwordBytes = Data(password.utf8)
    defer { passwordBytes.resetBytes(in: 0..<passwordBytes.count) }
    return try deriveArgon2idRaw(secret: passwordBytes, salt: salt)
  }

  // MARK: Legacy PBKDF2-HMAC-SHA256 (600,000 iterations — unlock only)

  public static func derivePBKDF2(password: String, salt: Data) throws -> SymmetricKey {
    guard salt.count >= argon2MinSaltLength else { throw ConcordCryptoError.invalidInput }
    var output = [UInt8](repeating: 0, count: keyLength)
    defer { output.withUnsafeMutableBytes { _ = memset_s($0.baseAddress, $0.count, 0, $0.count) } }
    var passwordBytes = password.isEmpty ? [UInt8](repeating: 0, count: 1) : Array(password.utf8)
    let passwordCount = password.utf8.count
    defer {
      passwordBytes.withUnsafeMutableBytes { _ = memset_s($0.baseAddress, $0.count, 0, $0.count) }
    }
    let status = passwordBytes.withUnsafeBytes { pwd in
      salt.withUnsafeBytes { saltBuf in
        CCKeyDerivationPBKDF(
          CCPBKDFAlgorithm(kCCPBKDF2),
          pwd.baseAddress?.assumingMemoryBound(to: Int8.self),
          passwordCount,
          saltBuf.baseAddress?.assumingMemoryBound(to: UInt8.self),
          saltBuf.count,
          CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
          pbkdf2Iterations,
          &output,
          output.count)
      }
    }
    guard status == kCCSuccess else { throw ConcordCryptoError.keyDerivationFailed }
    return SymmetricKey(data: output)
  }

  public static func derivePreferencesKeyArgon2id(password: String, salt: Data) throws -> SymmetricKey {
    var domainSalt = salt + preferencesDomainSeparator
    defer { domainSalt.resetBytes(in: 0..<domainSalt.count) }
    return try deriveArgon2id(password: password, salt: domainSalt)
  }

  public static func derivePreferencesKeyPBKDF2(password: String, salt: Data) throws -> SymmetricKey {
    var domainSalt = salt + preferencesDomainSeparator
    defer { domainSalt.resetBytes(in: 0..<domainSalt.count) }
    return try derivePBKDF2(password: password, salt: domainSalt)
  }

  // MARK: AES-256-GCM, framed as 12-byte IV || ciphertext || 16-byte tag

  public static func seal(_ plaintext: Data, key: SymmetricKey) throws -> Data {
    guard key.bitCount == keyLength * 8 else { throw ConcordCryptoError.invalidInput }
    let box = try AES.GCM.seal(plaintext, using: key, nonce: AES.GCM.Nonce())
    guard let combined = box.combined, combined.count == ivLength + plaintext.count + tagLength
    else { throw ConcordCryptoError.invalidInput }
    return combined
  }

  public static func seal(_ plaintext: Data, key: SymmetricKey, aad: Data) throws -> Data {
    guard key.bitCount == keyLength * 8 else { throw ConcordCryptoError.invalidInput }
    let box = try AES.GCM.seal(plaintext, using: key, nonce: AES.GCM.Nonce(), authenticating: aad)
    guard let combined = box.combined, combined.count == ivLength + plaintext.count + tagLength
    else { throw ConcordCryptoError.invalidInput }
    return combined
  }

  /// Internal deterministic-nonce seam ONLY for @testable import conformance vector tests.
  /// Never exposed on the React Native bridge.
  static func seal(_ plaintext: Data, key: SymmetricKey, nonce: Data, aad: Data) throws -> Data {
    guard key.bitCount == keyLength * 8, nonce.count == ivLength else {
      throw ConcordCryptoError.invalidInput
    }
    let box = try AES.GCM.seal(
      plaintext, using: key, nonce: AES.GCM.Nonce(data: nonce), authenticating: aad)
    return Data(box.ciphertext) + Data(box.tag)
  }

  public static func open(_ blob: Data, key: SymmetricKey) throws -> Data {
    guard key.bitCount == keyLength * 8, blob.count >= ivLength + tagLength else {
      throw ConcordCryptoError.invalidInput
    }
    do {
      return try AES.GCM.open(AES.GCM.SealedBox(combined: blob), using: key)
    } catch {
      throw ConcordCryptoError.authenticationFailed
    }
  }

  public static func open(_ blob: Data, key: SymmetricKey, aad: Data) throws -> Data {
    guard key.bitCount == keyLength * 8, blob.count >= ivLength + tagLength else {
      throw ConcordCryptoError.invalidInput
    }
    do {
      let box = try AES.GCM.SealedBox(combined: blob)
      return try AES.GCM.open(box, using: key, authenticating: aad)
    } catch {
      throw ConcordCryptoError.authenticationFailed
    }
  }

  // MARK: RSA-OAEP-4096 / SHA-256

  public static func generateRSAKeyPair() throws -> (privateKey: SecKey, publicKey: SecKey) {
    let attributes: [CFString: Any] = [
      kSecAttrKeyType: kSecAttrKeyTypeRSA,
      kSecAttrKeySizeInBits: rsaBits,
      kSecAttrIsPermanent: false,
    ]
    var error: Unmanaged<CFError>?
    guard let privateKey = SecKeyCreateRandomKey(attributes as CFDictionary, &error),
      let publicKey = SecKeyCopyPublicKey(privateKey)
    else { throw ConcordCryptoError.rsaFailure }
    return (privateKey, publicKey)
  }

  public static func rsaEncrypt(_ data: Data, publicKey: SecKey) throws -> Data {
    var error: Unmanaged<CFError>?
    guard SecKeyIsAlgorithmSupported(publicKey, .encrypt, oaep),
      let sealed = SecKeyCreateEncryptedData(publicKey, oaep, data as CFData, &error)
    else { throw ConcordCryptoError.rsaFailure }
    return sealed as Data
  }

  public static func rsaDecrypt(_ data: Data, privateKey: SecKey) throws -> Data {
    var error: Unmanaged<CFError>?
    guard SecKeyIsAlgorithmSupported(privateKey, .decrypt, oaep),
      let opened = SecKeyCreateDecryptedData(privateKey, oaep, data as CFData, &error)
    else { throw ConcordCryptoError.rsaFailure }
    return opened as Data
  }

  // MARK: WebCrypto key encodings (SPKI public, PKCS#8 private) <-> Security.framework PKCS#1

  /// DER AlgorithmIdentifier { rsaEncryption, NULL }, exactly as WebCrypto exports it.
  static let rsaAlgorithmIdentifier = Data([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ])

  public static func spki(publicKey: SecKey) throws -> Data {
    guard let attrs = SecKeyCopyAttributes(publicKey) as? [CFString: Any],
      let keyClass = attrs[kSecAttrKeyClass],
      CFEqual(keyClass as CFTypeRef, kSecAttrKeyClassPublic)
    else { throw ConcordCryptoError.wrongKeyKind }
    let pkcs1 = try externalRepresentation(publicKey)
    return DER.sequence(rsaAlgorithmIdentifier + DER.element(0x03, Data([0x00]) + pkcs1))
  }

  public static func spki(privateKey: SecKey) throws -> Data {
    guard let publicKey = SecKeyCopyPublicKey(privateKey) else {
      throw ConcordCryptoError.rsaFailure
    }
    return try spki(publicKey: publicKey)
  }

  public static func publicKey(spki: Data) throws -> SecKey {
    var reader = DER.Reader(spki)
    var outer = try reader.readSequence()
    try reader.finish()
    guard try outer.readElement(0x30, raw: true) == rsaAlgorithmIdentifier else {
      throw ConcordCryptoError.invalidInput
    }
    let bits = try outer.readElement(0x03)
    try outer.finish()
    guard bits.first == 0x00 else { throw ConcordCryptoError.invalidInput }
    return try rsaKey(bits.dropFirst(), keyClass: kSecAttrKeyClassPublic)
  }

  public static func pkcs8(privateKey: SecKey) throws -> Data {
    guard let attrs = SecKeyCopyAttributes(privateKey) as? [CFString: Any],
      let keyClass = attrs[kSecAttrKeyClass],
      CFEqual(keyClass as CFTypeRef, kSecAttrKeyClassPrivate)
    else { throw ConcordCryptoError.wrongKeyKind }
    var pkcs1 = try externalRepresentation(privateKey)
    defer { pkcs1.resetBytes(in: 0..<pkcs1.count) }
    return DER.sequence(
      DER.element(0x02, Data([0x00])) + rsaAlgorithmIdentifier + DER.element(0x04, pkcs1))
  }

  public static func privateKey(pkcs8: Data) throws -> SecKey {
    var reader = DER.Reader(pkcs8)
    var outer = try reader.readSequence()
    try reader.finish()
    guard try outer.readElement(0x02) == Data([0x00]),
      try outer.readElement(0x30, raw: true) == rsaAlgorithmIdentifier
    else { throw ConcordCryptoError.invalidInput }
    var pkcs1 = try outer.readElement(0x04)
    defer { pkcs1.resetBytes(in: 0..<pkcs1.count) }
    // WebCrypto exports no optional attributes; anything after the key is rejected.
    try outer.finish()
    return try rsaKey(pkcs1, keyClass: kSecAttrKeyClassPrivate)
  }

  private static func externalRepresentation(_ key: SecKey) throws -> Data {
    var error: Unmanaged<CFError>?
    guard let data = SecKeyCopyExternalRepresentation(key, &error) else {
      throw ConcordCryptoError.rsaFailure
    }
    return data as Data
  }

  private static func rsaKey(_ pkcs1: Data, keyClass: CFString) throws -> SecKey {
    let attributes: [CFString: Any] = [
      kSecAttrKeyType: kSecAttrKeyTypeRSA,
      kSecAttrKeyClass: keyClass,
    ]
    var error: Unmanaged<CFError>?
    guard let key = SecKeyCreateWithData(pkcs1 as CFData, attributes as CFDictionary, &error),
      let attributesOut = SecKeyCopyAttributes(key) as? [CFString: Any],
      (attributesOut[kSecAttrKeySizeInBits] as? Int) == rsaBits
    else { throw ConcordCryptoError.invalidInput }
    return key
  }

  // MARK: Desktop flows

  /// crypto.ts unwrapPrivateKey: AES-GCM-open the PKCS#8 blob with the Argon2id/PBKDF2 key.
  public static func unwrapPrivateKey(_ wrapped: Data, wrappingKey: SymmetricKey) throws -> SecKey {
    var pkcs8Bytes = try open(wrapped, key: wrappingKey)
    defer { pkcs8Bytes.resetBytes(in: 0..<pkcs8Bytes.count) }
    return try privateKey(pkcs8: pkcs8Bytes)
  }

  /// crypto.ts wrapPrivateKey.
  public static func wrapPrivateKey(_ privateKey: SecKey, wrappingKey: SymmetricKey) throws -> Data {
    var pkcs8Bytes = try pkcs8(privateKey: privateKey)
    defer { pkcs8Bytes.resetBytes(in: 0..<pkcs8Bytes.count) }
    return try seal(pkcs8Bytes, key: wrappingKey)
  }

  /// crypto.ts unwrapChannelKey: RSA-OAEP-decrypt 32 raw AES key bytes.
  public static func unwrapChannelKey(_ wrapped: Data, privateKey: SecKey) throws -> SymmetricKey {
    var raw = try rsaDecrypt(wrapped, privateKey: privateKey)
    defer { raw.resetBytes(in: 0..<raw.count) }
    guard raw.count == keyLength else { throw ConcordCryptoError.invalidInput }
    return SymmetricKey(data: raw)
  }

  /// crypto.ts wrapChannelKey.
  public static func wrapChannelKey(_ channelKey: SymmetricKey, publicKey: SecKey) throws -> Data {
    guard channelKey.bitCount == keyLength * 8 else { throw ConcordCryptoError.invalidInput }
    return try channelKey.withUnsafeBytes { try rsaEncrypt(Data($0), publicKey: publicKey) }
  }

  /// crypto.ts encryptMessage / decryptMessage: UTF-8 text in the framed AES-GCM blob.
  public static func encryptMessage(_ plaintext: String, channelKey: SymmetricKey) throws -> Data {
    try seal(Data(plaintext.utf8), key: channelKey)
  }

  public static func decryptMessage(_ blob: Data, channelKey: SymmetricKey) throws -> String {
    let plaintext = try open(blob, key: channelKey)
    // TextDecoder replaces invalid UTF-8; authenticated desktop output is always valid UTF-8,
    // so anything else is rejected rather than silently repaired.
    guard let text = String(data: plaintext, encoding: .utf8) else {
      throw ConcordCryptoError.invalidInput
    }
    return text
  }

  /// Desktop encryptBlob / decryptBlob: UTF-8 JSON in the framed AES-GCM blob.
  public static func encryptBlob(_ plaintextJson: String, preferencesKey: SymmetricKey) throws
    -> Data
  {
    try seal(Data(plaintextJson.utf8), key: preferencesKey)
  }

  public static func decryptBlob(_ blob: Data, preferencesKey: SymmetricKey) throws -> String {
    let plaintext = try open(blob, key: preferencesKey)
    guard let text = String(data: plaintext, encoding: .utf8) else {
      throw ConcordCryptoError.invalidInput
    }
    return text
  }
}

// MARK: - ADR-0051 Non-Media E2EE v1 (Production Primitives & Dormant Readers)

public enum ConcordNonmediaV1 {
  public static let maxContextBytes = 4096
  public static let maxDescriptorBytes = 256
  public static let maxSafeInt: Int64 = 9_007_199_254_740_991
  public static let pinnedMemoryKiB: Int64 = 65_536
  public static let pinnedIterations: Int64 = 3
  public static let pinnedParallelism: Int64 = 4
  static let upgradeChallengeTag = Data("concord-upgrade-challenge-v1\0".utf8)
  static let upgradeSubmissionTag = Data("concord-upgrade-submission-v1\0".utf8)
  static let upgradeProofTag = Data("concord-upgrade-proof-v1\0".utf8)
  static let legacyLoginTag = Data("concord-legacy-login-v1\0".utf8)
  static let credentialRootTag = Data("concord-credential-root-v1\0".utf8)
  static let credentialBindTag = Data("concord-credential-bind-v1\0".utf8)

  public static let fieldNames: [String: [String]] = [
    "message-v1": ["realm", "scope", "scope_id", "message_id", "sender_id", "key_epoch", "content_kind"],
    "blob-v1": ["realm", "account_id", "blob_purpose", "schema_version"],
    "account-ek-wrap-v1": ["realm", "account_id", "key_purpose", "account_key_generation", "credential_generation"],
    "recovery-wrap-v1": ["realm", "account_id", "key_purpose", "recovery_purpose", "recovery_key_generation", "account_key_generation"],
    "recovery-prefs-wrap-v1": ["realm", "account_id", "key_purpose", "recovery_purpose", "recovery_key_generation", "credential_generation"],
    "attachment-v4": ["realm", "scope", "scope_id", "file_id", "uploader_id", "key_epoch", "file_nonce_b64", "flags", "chunk_index", "total_chunks", "chunk_size"],
    "channel-key-capsule-v1": ["realm", "scope", "scope_id", "key_epoch", "recipient_id", "recipient_key_generation", "distributor_id", "distributor_root_digest_b64"],
  ]

  public struct CredentialDescriptor: Equatable {
    public let realm: String
    public let subjectBase64: String
    public let subject: Data
    public let generation: Int64
    public let saltBase64: String
    public let salt: Data
    public let mKib: Int64
    public let t: Int64
    public let p: Int64
  }

  public struct DerivedSplitCredential {
    public let authProofBase64Url: String
    public let wrapKey: SymmetricKey
    public let preferencesKey: SymmetricKey
  }

  public struct AttachmentV4Base: Equatable {
    public let realm: String
    public let scope: String
    public let scopeId: String
    public let fileId: String
    public let uploaderId: String
    public let keyEpoch: Int64

    public init(
      realm: String, scope: String, scopeId: String, fileId: String, uploaderId: String,
      keyEpoch: Int64
    ) {
      self.realm = realm
      self.scope = scope
      self.scopeId = scopeId
      self.fileId = fileId
      self.uploaderId = uploaderId
      self.keyEpoch = keyEpoch
    }
  }

  static func canonicalUUID(_ value: Any) -> Bool {
    guard let id = value as? String else { return false }
    return id.range(
      of: "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
      options: .regularExpression) != nil
  }

  static func exactInt(_ value: Any) -> Int64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
      number.doubleValue.isFinite, number.doubleValue == Double(number.int64Value)
    else { return nil }
    return number.int64Value
  }

  public static func encodeContext(tag: String, fields: [Any]) throws -> Data {
    guard validContext(tag: tag, fields: fields) else { throw ConcordCryptoError.invalidContext }
    let payload: [Any] = ["concord-e2ee-context", 1, tag] + fields
    let data = try JSONSerialization.data(withJSONObject: payload, options: [.withoutEscapingSlashes])
    guard data.count <= maxContextBytes else { throw ConcordCryptoError.invalidContext }
    return data
  }

  public static func parseContext(_ data: Data) throws -> (tag: String, fields: [Any]) {
    guard data.count <= maxContextBytes,
      let values = try? JSONSerialization.jsonObject(with: data) as? [Any],
      values.count >= 3,
      values[0] as? String == "concord-e2ee-context",
      exactInt(values[1]) == 1,
      let tag = values[2] as? String,
      let names = fieldNames[tag],
      values.count == names.count + 3
    else { throw ConcordCryptoError.invalidContext }
    let suffix = Array(values.dropFirst(3))
    let canonical = try JSONSerialization.data(
      withJSONObject: ["concord-e2ee-context", 1, tag] + suffix,
      options: [.withoutEscapingSlashes])
    guard canonical == data, validContext(tag: tag, fields: suffix) else {
      throw ConcordCryptoError.invalidContext
    }
    return (tag, suffix)
  }

  public static func validContext(tag: String, fields: [Any]) -> Bool {
    guard let names = fieldNames[tag], names.count == fields.count else { return false }
    for (index, name) in names.enumerated() {
      if !validContextField(tag: tag, names: names, fields: fields, name: name, value: fields[index]) {
        return false
      }
    }
    return true
  }

  private static func validContextField(
    tag: String, names: [String], fields: [Any], name: String, value: Any
  ) -> Bool {
    switch name {
    case "scope":
      return value as? String == "channel" || value as? String == "dm"
    case "content_kind":
      return value as? String == "message-body"
    case "blob_purpose":
      return ["preferences", "saved_gifs", "friend_organization", "presence_overrides"]
        .contains(value as? String ?? "")
    case "key_purpose":
      let expected =
        tag == "recovery-prefs-wrap-v1"
        ? "preferences-aes256-gcm" : "account-rsa-oaep4096-pss-sha256"
      return value as? String == expected
    case "recovery_purpose":
      return value as? String == "user-account-recovery-key"
    case "schema_version":
      return exactInt(value) == 1
    case "flags":
      return exactInt(value) == 0
    case "chunk_size":
      return exactInt(value) == ConcordAttachment.chunkSize
    case "total_chunks":
      return (1...10_000).contains(exactInt(value) ?? -1)
    case "chunk_index":
      guard let totalIdx = names.firstIndex(of: "total_chunks"),
        let total = exactInt(fields[totalIdx]), total >= 1
      else { return false }
      return (0..<total).contains(exactInt(value) ?? -1)
    case "file_nonce_b64":
      guard let text = value as? String,
        let decoded = try? ConcordCrypto.decodeCanonicalBase64(text, expectedLength: 16)
      else { return false }
      return decoded.count == 16
    case "distributor_root_digest_b64":
      guard let text = value as? String,
        let decoded = try? ConcordCrypto.decodeCanonicalBase64(text, expectedLength: 48)
      else { return false }
      return decoded.count == 48
    default:
      if name == "key_epoch" || name.hasSuffix("generation") {
        return (1...maxSafeInt).contains(exactInt(value) ?? -1)
      }
      return canonicalUUID(value)
    }
  }

  public static func parseCredentialDescriptor(
    _ descriptorData: Data, authenticatedRealm: String? = nil
  ) throws -> CredentialDescriptor {
    guard descriptorData.count <= maxDescriptorBytes,
      let arr = try? JSONSerialization.jsonObject(with: descriptorData) as? [Any],
      arr.count == 8,
      arr[0] as? String == "split-auth-wrap-v1",
      canonicalUUID(arr[1]),
      let realm = arr[1] as? String,
      let subjectText = arr[2] as? String,
      let subject = try? ConcordCrypto.decodeCanonicalBase64(subjectText, expectedLength: 32),
      let generation = exactInt(arr[3]), (1...maxSafeInt).contains(generation),
      let saltText = arr[4] as? String,
      let salt = try? ConcordCrypto.decodeCanonicalBase64(saltText, expectedLength: 16),
      let mKib = exactInt(arr[5]),
      let t = exactInt(arr[6]),
      let p = exactInt(arr[7]),
      let canonical = try? JSONSerialization.data(withJSONObject: arr, options: [.withoutEscapingSlashes]),
      canonical == descriptorData
    else { throw ConcordCryptoError.invalidContext }
    guard mKib == pinnedMemoryKiB, t == pinnedIterations, p == pinnedParallelism else {
      throw ConcordCryptoError.weakParameters
    }
    if let authenticatedRealm, realm != authenticatedRealm {
      throw ConcordCryptoError.wrongRealm
    }
    return CredentialDescriptor(
      realm: realm, subjectBase64: subjectText, subject: subject, generation: generation,
      saltBase64: saltText, salt: salt, mKib: mKib, t: t, p: p)
  }

  static func hmac(_ data: Data, key: Data) -> Data {
    Data(HMAC<SHA256>.authenticationCode(for: data, using: SymmetricKey(data: key)))
  }

  static func expand(_ prk: Data, label: String) -> Data {
    hmac(Data(label.utf8) + Data([0x00, 0x01]), key: prk)
  }

  public static func deriveSplitCredential(
    password: String, descriptor: CredentialDescriptor
  ) throws -> DerivedSplitCredential {
    guard descriptor.mKib == pinnedMemoryKiB, descriptor.t == pinnedIterations,
      descriptor.p == pinnedParallelism
    else { throw ConcordCryptoError.weakParameters }
    let rootKey = try ConcordCrypto.deriveArgon2id(
      password: password, salt: descriptor.salt + credentialRootTag)
    var rootBytes = rootKey.withUnsafeBytes { Data($0) }
    defer { rootBytes.resetBytes(in: 0..<rootBytes.count) }
    var genBE = UInt64(descriptor.generation).bigEndian
    let bind =
      credentialBindTag + Data(descriptor.realm.utf8) + descriptor.subject
      + withUnsafeBytes(of: &genBE) { Data($0) }
    var prk = hmac(rootBytes, key: bind)
    defer { prk.resetBytes(in: 0..<prk.count) }
    var authBytes = expand(prk, label: "concord-auth-secret-v1")
    defer { authBytes.resetBytes(in: 0..<authBytes.count) }
    var wrapBytes = expand(prk, label: "concord-wrap-key-v1")
    defer { wrapBytes.resetBytes(in: 0..<wrapBytes.count) }
    var prefsBytes = expand(prk, label: "concord-prefs-key-v1")
    defer { prefsBytes.resetBytes(in: 0..<prefsBytes.count) }
    return DerivedSplitCredential(
      authProofBase64Url: authBytes.base64URLEncodedWithoutPadding,
      wrapKey: SymmetricKey(data: wrapBytes),
      preferencesKey: SymmetricKey(data: prefsBytes))
  }

  public static func computeLegacyLoginProof(
    password: String, mKib: Int64, t: Int64, p: Int64, legacySalt: Data, realm: String,
    subject: Data, emailUtf8: Data, nonce: Data
  ) throws -> Data {
    guard mKib == pinnedMemoryKiB, t == pinnedIterations, p == pinnedParallelism else {
      throw ConcordCryptoError.weakParameters
    }
    guard legacySalt.count == 16, canonicalUUID(realm), subject.count == 32, nonce.count == 32
    else { throw ConcordCryptoError.invalidContext }
    let verifierKey = try ConcordCrypto.deriveArgon2id(password: password, salt: legacySalt)
    var verifier = verifierKey.withUnsafeBytes { Data($0) }
    defer { verifier.resetBytes(in: 0..<verifier.count) }
    let emailDigest = Data(SHA256.hash(data: emailUtf8))
    let message = legacyLoginTag + Data(realm.utf8) + subject + emailDigest + nonce
    return hmac(message, key: verifier)
  }

  public static func openUpgradeChallenge(
    challengeCiphertext: Data, ticket: Data, privateKey: SecKey
  ) throws -> SymmetricKey {
    guard ticket.count == 32 else { throw ConcordCryptoError.invalidInput }
    var opened = try ConcordCrypto.rsaDecrypt(challengeCiphertext, privateKey: privateKey)
    defer { opened.resetBytes(in: 0..<opened.count) }
    let expectedLength = upgradeChallengeTag.count + 32 + 32
    guard opened.count == expectedLength,
      opened.prefix(upgradeChallengeTag.count) == upgradeChallengeTag
    else { throw ConcordCryptoError.authenticationFailed }
    let ticketDigest = Data(SHA256.hash(data: ticket))
    let embeddedDigest = opened.subdata(in: upgradeChallengeTag.count..<(upgradeChallengeTag.count + 32))
    guard constantTimeEqual(embeddedDigest, ticketDigest) else {
      throw ConcordCryptoError.authenticationFailed
    }
    let secretStart = upgradeChallengeTag.count + 32
    return SymmetricKey(data: opened.subdata(in: secretStart..<expectedLength))
  }

  public static func validSubmission(_ fields: [Data]) -> Bool {
    guard fields.count == 14 else { return false }
    return stride(from: 4, to: 14, by: 2).allSatisfy { i in
      guard let text = String(data: fields[i], encoding: .utf8),
        let version = Int64(text),
        String(version) == text,
        (0...maxSafeInt).contains(version)
      else { return false }
      return version != 0 || fields[i + 1].isEmpty
    }
  }

  public static func computeUpgradeProof(
    secret: SymmetricKey, ticket: Data, submissionFields: [Data]
  ) throws -> Data {
    guard ticket.count == 32, validSubmission(submissionFields) else {
      throw ConcordCryptoError.invalidInput
    }
    var submission = upgradeSubmissionTag
    for field in submissionFields {
      var lenBE = UInt32(field.count).bigEndian
      submission += withUnsafeBytes(of: &lenBE) { Data($0) }
      submission += field
    }
    let submissionDigest = Data(SHA256.hash(data: submission))
    let ticketDigest = Data(SHA256.hash(data: ticket))
    let message = upgradeProofTag + ticketDigest + submissionDigest
    return secret.withUnsafeBytes { hmac(message, key: Data($0)) }
  }

  public static func openTextEnvelope(
    format: String, envelope: String, key: SymmetricKey, expectedTag: String, expectedFields: [Any]
  ) throws -> Data {
    let prefix: String
    switch format {
    case "m1": guard expectedTag == "message-v1" else { throw ConcordCryptoError.invalidContext }; prefix = "m1:"
    case "b1": guard expectedTag == "blob-v1" else { throw ConcordCryptoError.invalidContext }; prefix = "b1:"
    case "ek1": guard expectedTag == "account-ek-wrap-v1" else { throw ConcordCryptoError.invalidContext }; prefix = "ek1:"
    case "rw1-private": guard expectedTag == "recovery-wrap-v1" else { throw ConcordCryptoError.invalidContext }; prefix = "rw1:"
    case "rw1-preferences": guard expectedTag == "recovery-prefs-wrap-v1" else { throw ConcordCryptoError.invalidContext }; prefix = "rw1:"
    default: throw ConcordCryptoError.invalidContext
    }
    let aad = try encodeContext(tag: expectedTag, fields: expectedFields)
    guard envelope.hasPrefix(prefix) else { throw ConcordCryptoError.invalidContext }
    let payload = try ConcordCrypto.decodeCanonicalBase64(String(envelope.dropFirst(prefix.count)))
    guard payload.count >= ConcordCrypto.ivLength + ConcordCrypto.tagLength else {
      throw ConcordCryptoError.invalidContext
    }
    return try ConcordCrypto.open(payload, key: key, aad: aad)
  }

  public static func constantTimeEqual(_ lhs: Data, _ rhs: Data) -> Bool {
    guard lhs.count == rhs.count else { return false }
    var diff: UInt8 = 0
    for (a, b) in zip(lhs, rhs) { diff |= a ^ b }
    return diff == 0
  }
}

// MARK: - Recovery Key & Trusted Device Recovery v2 (P-384 ECDH)

public enum ConcordRecovery {
  static let base58Alphabet = Array("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz")
  static let tdrEncryptionInfo = Data("concord-trusted-device-recovery/v2/encryption".utf8)
  static let tdrFingerprintInfo = Data("concord-trusted-device-recovery/v2/fingerprint".utf8)
  static let tdrEnvelopeVersion: UInt8 = 0x02
  static let tdrMinEnvelopeBytes = 30
  static let tdrMaxEnvelopeBytes = 8192
  static let tdrMaxPayloadChars = 10_924

  public static func base58Encode(_ bytes: Data) -> String {
    let input = [UInt8](bytes)
    let leadingZeros = input.prefix(while: { $0 == 0 }).count
    var digits: [Int] = []
    for byte in input {
      var carry = Int(byte)
      for i in 0..<digits.count {
        carry += digits[i] << 8
        digits[i] = carry % 58
        carry /= 58
      }
      while carry > 0 {
        digits.append(carry % 58)
        carry /= 58
      }
    }
    let prefix = String(repeating: "1", count: leadingZeros)
    let body = digits.reversed().map { base58Alphabet[$0] }
    return prefix + String(body)
  }

  public static func base58Decode(_ text: String) throws -> Data {
    let chars = Array(text)
    let leadingOnes = chars.prefix(while: { $0 == "1" }).count
    var bytes: [UInt8] = []
    for ch in chars {
      guard let idx = base58Alphabet.firstIndex(of: ch) else {
        throw ConcordCryptoError.invalidInput
      }
      var carry = idx
      for i in 0..<bytes.count {
        carry += Int(bytes[i]) * 58
        bytes[i] = UInt8(carry & 0xff)
        carry >>= 8
      }
      while carry > 0 {
        bytes.append(UInt8(carry & 0xff))
        carry >>= 8
      }
    }
    return Data(repeating: 0, count: leadingOnes) + Data(bytes.reversed())
  }

  public static func generateRecoveryKey() throws -> String {
    var raw = try ConcordCrypto.randomBytes(32)
    defer { raw.resetBytes(in: 0..<raw.count) }
    let encoded = base58Encode(raw)
    var groups: [String] = []
    var start = encoded.startIndex
    while start < encoded.endIndex {
      let end = encoded.index(start, offsetBy: 5, limitedBy: encoded.endIndex) ?? encoded.endIndex
      groups.append(String(encoded[start..<end]))
      start = end
    }
    return groups.joined(separator: "-")
  }

  public static func parseRecoveryKey(_ key: String) throws -> Data {
    let cleaned = key.filter { !$0.isWhitespace && $0 != "-" }
    var decoded = try base58Decode(cleaned)
    guard decoded.count == 32 else {
      decoded.resetBytes(in: 0..<decoded.count)
      throw ConcordCryptoError.invalidInput
    }
    return decoded
  }

  public struct WrappedRecoveryKeys {
    public let wrappedPrivateKey: Data
    public let privateKeySalt: Data
    public let wrappedPreferencesKey: Data?
    public let preferencesKeySalt: Data?
  }

  public static func wrapKeysWithRecoveryKey(
    privateKey: SecKey, preferencesKey: SymmetricKey?, recoveryKeyBase58: String
  ) throws -> WrappedRecoveryKeys {
    var recoveryBytes = try parseRecoveryKey(recoveryKeyBase58)
    defer { recoveryBytes.resetBytes(in: 0..<recoveryBytes.count) }
    let privSalt = try ConcordCrypto.randomBytes(16)
    let privWrapKey = try ConcordCrypto.deriveArgon2idRaw(secret: recoveryBytes, salt: privSalt)
    let wrappedPriv = try ConcordCrypto.wrapPrivateKey(privateKey, wrappingKey: privWrapKey)
    if let preferencesKey {
      let prefsSalt = try ConcordCrypto.randomBytes(16)
      let prefsWrapKey = try ConcordCrypto.deriveArgon2idRaw(secret: recoveryBytes, salt: prefsSalt)
      var rawPrefs = preferencesKey.withUnsafeBytes { Data($0) }
      defer { rawPrefs.resetBytes(in: 0..<rawPrefs.count) }
      let wrappedPrefs = try ConcordCrypto.seal(rawPrefs, key: prefsWrapKey)
      return WrappedRecoveryKeys(
        wrappedPrivateKey: wrappedPriv, privateKeySalt: privSalt,
        wrappedPreferencesKey: wrappedPrefs, preferencesKeySalt: prefsSalt)
    }
    return WrappedRecoveryKeys(
      wrappedPrivateKey: wrappedPriv, privateKeySalt: privSalt,
      wrappedPreferencesKey: nil, preferencesKeySalt: nil)
  }

  public static func unwrapKeysWithRecoveryKey(
    wrappedPrivateKey: Data, privateKeySalt: Data, wrappedPreferencesKey: Data?,
    preferencesKeySalt: Data?, recoveryKeyBase58: String
  ) throws -> (privateKey: SecKey, preferencesKey: SymmetricKey?, spki: Data) {
    var recoveryBytes = try parseRecoveryKey(recoveryKeyBase58)
    defer { recoveryBytes.resetBytes(in: 0..<recoveryBytes.count) }
    let privWrapKey = try ConcordCrypto.deriveArgon2idRaw(secret: recoveryBytes, salt: privateKeySalt)
    let privateKey = try ConcordCrypto.unwrapPrivateKey(wrappedPrivateKey, wrappingKey: privWrapKey)
    let spki = try ConcordCrypto.spki(privateKey: privateKey)
    if let wrappedPreferencesKey, let preferencesKeySalt {
      let prefsWrapKey = try ConcordCrypto.deriveArgon2idRaw(
        secret: recoveryBytes, salt: preferencesKeySalt)
      var rawPrefs = try ConcordCrypto.open(wrappedPreferencesKey, key: prefsWrapKey)
      defer { rawPrefs.resetBytes(in: 0..<rawPrefs.count) }
      guard rawPrefs.count == ConcordCrypto.keyLength else { throw ConcordCryptoError.invalidInput }
      return (privateKey, SymmetricKey(data: rawPrefs), spki)
    }
    return (privateKey, nil, spki)
  }

  // MARK: Trusted Device Recovery v2 (P-384 ECDH)

  public struct TdrSession {
    public let encryptionKey: SymmetricKey
    public let transcriptHash: Data
    public let fingerprint: String
  }

  public static func generateP384KeyPair() throws -> (
    privateKey: P384.KeyAgreement.PrivateKey, publicKeyX963: Data, nonce: Data
  ) {
    let privateKey = P384.KeyAgreement.PrivateKey()
    // MUST use x963Representation (97 bytes: 0x04 || X(48) || Y(48)), NOT rawRepresentation (96B).
    let pub = privateKey.publicKey.x963Representation
    guard pub.count == 97, pub.first == 0x04 else { throw ConcordCryptoError.ecFailure }
    let nonce = try ConcordCrypto.randomBytes(32)
    return (privateKey, pub, nonce)
  }

  public static func formatFingerprint(_ bytes: Data) -> String {
    let hex = bytes.map { String(format: "%02X", $0) }.joined()
    var groups: [String] = []
    var idx = hex.startIndex
    while idx < hex.endIndex {
      let end = hex.index(idx, offsetBy: 4, limitedBy: hex.endIndex) ?? hex.endIndex
      groups.append(String(hex[idx..<end]))
      idx = end
    }
    return groups.joined(separator: " ")
  }

  public static func deriveTdrSession(
    privateKey: P384.KeyAgreement.PrivateKey, peerPublicKeyX963: Data, canonicalTranscript: Data
  ) throws -> TdrSession {
    guard peerPublicKeyX963.count == 97, peerPublicKeyX963.first == 0x04 else {
      throw ConcordCryptoError.invalidInput
    }
    let peer: P384.KeyAgreement.PublicKey
    do {
      peer = try P384.KeyAgreement.PublicKey(x963Representation: peerPublicKeyX963)
    } catch {
      throw ConcordCryptoError.invalidInput
    }
    let shared: SharedSecret
    do {
      shared = try privateKey.sharedSecretFromKeyAgreement(with: peer)
    } catch {
      throw ConcordCryptoError.ecFailure
    }
    let transcriptHash = Data(SHA256.hash(data: canonicalTranscript))
    let encryptionKey = shared.hkdfDerivedSymmetricKey(
      using: SHA256.self, salt: transcriptHash, sharedInfo: tdrEncryptionInfo, outputByteCount: 32)
    let fpKey = shared.hkdfDerivedSymmetricKey(
      using: SHA256.self, salt: transcriptHash, sharedInfo: tdrFingerprintInfo, outputByteCount: 16)
    let fpBytes = fpKey.withUnsafeBytes { Data($0) }
    return TdrSession(
      encryptionKey: encryptionKey, transcriptHash: transcriptHash,
      fingerprint: formatFingerprint(fpBytes))
  }

  public static func encryptTdrApproval(
    pkcs8: Data, sessionKey: SymmetricKey, transcriptHash: Data
  ) throws -> Data {
    guard transcriptHash.count == 32 else { throw ConcordCryptoError.invalidInput }
    let sealed = try ConcordCrypto.seal(pkcs8, key: sessionKey, aad: transcriptHash)
    let envelope = Data([tdrEnvelopeVersion]) + sealed
    guard envelope.count >= tdrMinEnvelopeBytes, envelope.count <= tdrMaxEnvelopeBytes else {
      throw ConcordCryptoError.invalidInput
    }
    return envelope
  }

  /// Internal deterministic-IV seam for @testable import TDR v2 conformance tests only.
  static func encryptTdrApproval(
    pkcs8: Data, sessionKey: SymmetricKey, transcriptHash: Data, iv: Data
  ) throws -> Data {
    guard transcriptHash.count == 32, iv.count == ConcordCrypto.ivLength else {
      throw ConcordCryptoError.invalidInput
    }
    let sealed = try ConcordCrypto.seal(pkcs8, key: sessionKey, nonce: iv, aad: transcriptHash)
    return Data([tdrEnvelopeVersion]) + iv + sealed
  }

  public static func decryptTdrApproval(
    envelope: Data, sessionKey: SymmetricKey, transcriptHash: Data
  ) throws -> Data {
    guard transcriptHash.count == 32, envelope.count >= tdrMinEnvelopeBytes,
      envelope.count <= tdrMaxEnvelopeBytes, envelope.first == tdrEnvelopeVersion
    else { throw ConcordCryptoError.invalidInput }
    return try ConcordCrypto.open(Data(envelope.dropFirst()), key: sessionKey, aad: transcriptHash)
  }
}

/// Desktop attachment files, matching client/desktop/src/renderer/utils/crypto/
/// attachmentChunkedCrypto.ts (v2 and v3 chunked envelopes) and attachmentCrypto.ts (legacy
/// single-shot blobs). Decrypts file to file, one chunk in memory at a time.
public enum ConcordAttachment {
  static let headerLength = 28
  /// IV and tag around every chunk.
  static let chunkOverhead = 28
  static let chunkSize: Int64 = 8_388_608
  static let maxChunks: Int64 = 10_000
  /// A legacy blob is one AES-GCM message, so it decrypts in memory; refuse very large ones.
  static let maxLegacyBytes: Int64 = 32 * 1024 * 1024

  public struct Header: Equatable {
    public let version: UInt8
    public let flags: UInt8
    public let chunkSize: UInt32
    public let totalChunks: UInt32
    public let nonce: Data
  }

  enum Kind: Equatable {
    case legacy
    case chunked(Header)
    case unsupported
  }

  /// v3/v4 chunk 0 gives up the header's 28 bytes; that is the whole difference from v2.
  static func budget(version: UInt8, chunkSize: Int64, index: UInt32) -> Int64 {
    chunkSize - (index == 0 && (version == 3 || version == 4) ? Int64(headerLength) : 0)
  }

  static func plaintextOffset(version: UInt8, chunkSize: Int64, index: UInt32) -> Int64 {
    if index == 0 { return 0 }
    return budget(version: version, chunkSize: chunkSize, index: 0)
      + Int64(index - 1) * chunkSize
  }

  static func chunkCount(version: UInt8, chunkSize: Int64, plaintext: Int64) -> Int64 {
    let first = budget(version: version, chunkSize: chunkSize, index: 0)
    if plaintext <= first { return 1 }
    return 1 + (plaintext - first + chunkSize - 1) / chunkSize
  }

  public static func expectedCiphertextLength(version: UInt8, plaintextBytes: Int64) throws -> Int64 {
    guard version == 2 || version == 3, plaintextBytes >= 1 else {
      throw ConcordCryptoError.unsupportedFormat
    }
    let chunks = chunkCount(version: version, chunkSize: chunkSize, plaintext: plaintextBytes)
    guard chunks >= 1, chunks <= maxChunks else { throw ConcordCryptoError.tooLarge }
    return Int64(headerLength) + plaintextBytes + chunks * Int64(chunkOverhead)
  }

  public static func makeHeader(version: UInt8, plaintextBytes: Int64) throws -> Header {
    guard version == 2 || version == 3 else { throw ConcordCryptoError.unsupportedFormat }
    guard plaintextBytes >= 1 else { throw ConcordCryptoError.invalidInput }
    let chunks = chunkCount(version: version, chunkSize: chunkSize, plaintext: plaintextBytes)
    guard chunks >= 1, chunks <= maxChunks else { throw ConcordCryptoError.tooLarge }
    let nonce = try ConcordCrypto.randomBytes(16)
    return Header(
      version: version, flags: 0, chunkSize: UInt32(chunkSize), totalChunks: UInt32(chunks),
      nonce: nonce)
  }

  public static func encodeHeader(_ header: Header) -> Data {
    var out = Data([0x43, 0x56, header.version, header.flags])
    for value in [header.chunkSize, header.totalChunks] {
      out += Data([
        UInt8(value >> 24), UInt8((value >> 16) & 0xff),
        UInt8((value >> 8) & 0xff), UInt8(value & 0xff),
      ])
    }
    out += header.nonce
    return out
  }

  /// classifyEnvelope: no trial decryption. The length arithmetic, not the "CV" magic, tells a
  /// chunked envelope from a legacy blob whose random IV happens to start with "CV".
  static func classify(head: Data, total: Int64) -> Kind {
    let h = [UInt8](head.prefix(headerLength))
    guard h.count == headerLength, h[0] == 0x43, h[1] == 0x56 else { return .legacy }
    let size = be32(h, 4)
    let chunks = be32(h, 8)
    guard size >= 1, chunks >= 1 else { return .legacy }
    let body = total - Int64(headerLength) - Int64(chunkOverhead) * Int64(chunks)
    guard body >= 1 else { return .legacy }
    let supported = h[2] == 2 || h[2] == 3
    let families: [UInt8] = supported ? [h[2]] : [2, 3]
    guard
      families.contains(where: {
        chunkCount(version: $0, chunkSize: Int64(size), plaintext: body) == Int64(chunks)
      })
    else { return .legacy }
    guard supported, h[3] == 0, Int64(size) == chunkSize else { return .unsupported }
    return .chunked(
      Header(version: h[2], flags: h[3], chunkSize: size, totalChunks: chunks, nonce: Data(h[12..<28])))
  }

  /// buildChunkAad: "CVA2"/"CVA3", version, flags, nonce, chunk index, chunk count, chunk size.
  static func aad(_ header: Header, index: UInt32) -> Data {
    var out = Data([0x43, 0x56, 0x41, 0x30 + header.version, header.version, header.flags])
    out += header.nonce
    for value in [index, header.totalChunks, header.chunkSize] {
      out += Data([UInt8(value >> 24), UInt8((value >> 16) & 0xff), UInt8((value >> 8) & 0xff), UInt8(value & 0xff)])
    }
    return out
  }

  private static func be32(_ bytes: [UInt8], _ at: Int) -> UInt32 {
    bytes[at..<(at + 4)].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
  }

  /// Encrypts one chunk from `source` to `partFile` with a fresh 12-byte IV.
  /// Chunk 0 carries the 28-byte envelope header ahead of its IV || ciphertext || tag.
  public static func encryptChunk(
    from source: URL, to partFile: URL, header: Header, chunkIndex: UInt32, key: SymmetricKey
  ) throws -> Int64 {
    guard key.bitCount == ConcordCrypto.keyLength * 8,
      header.version == 2 || header.version == 3,
      chunkIndex < header.totalChunks
    else { throw ConcordCryptoError.invalidInput }
    let reader = try FileHandle(forReadingFrom: source)
    defer { try? reader.close() }
    let plaintextTotal = try Int64(reader.seekToEnd())
    let start = plaintextOffset(version: header.version, chunkSize: Int64(header.chunkSize), index: chunkIndex)
    let remaining = plaintextTotal - start
    let take = min(remaining, budget(version: header.version, chunkSize: Int64(header.chunkSize), index: chunkIndex))
    guard start >= 0, take >= 1 else { throw ConcordCryptoError.invalidInput }
    try reader.seek(toOffset: UInt64(start))
    var plaintext = try reader.read(upToCount: Int(take)) ?? Data()
    defer { plaintext.resetBytes(in: 0..<plaintext.count) }
    guard Int64(plaintext.count) == take else { throw ConcordCryptoError.invalidInput }
    let sealed = try ConcordCrypto.seal(plaintext, key: key, aad: aad(header, index: chunkIndex))
    let files = FileManager.default
    try? files.removeItem(at: partFile)
    guard
      files.createFile(
        atPath: partFile.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete])
    else { throw ConcordCryptoError.invalidInput }
    var finished = false
    defer { if !finished { try? files.removeItem(at: partFile) } }
    let writer = try FileHandle(forWritingTo: partFile)
    defer { try? writer.close() }
    var written: Int64 = 0
    if chunkIndex == 0 {
      let hdr = encodeHeader(header)
      try writer.write(contentsOf: hdr)
      written += Int64(hdr.count)
    }
    try writer.write(contentsOf: sealed)
    written += Int64(sealed.count)
    finished = true
    return written
  }

  /// decryptAttachmentBlob, file to file. Fails closed: any failure removes the output, so no
  /// unauthenticated plaintext is left behind. Tampering, truncation and a wrong key are all
  /// authenticationFailed; a newer format is unsupportedFormat.
  public static func decrypt(at input: URL, to output: URL, key: SymmetricKey) throws {
    guard key.bitCount == ConcordCrypto.keyLength * 8 else { throw ConcordCryptoError.invalidInput }
    let reader = try FileHandle(forReadingFrom: input)
    defer { try? reader.close() }
    let total = try Int64(reader.seekToEnd())
    try reader.seek(toOffset: 0)
    let head = try reader.read(upToCount: headerLength) ?? Data()
    let kind = classify(head: head, total: total)
    if kind == .unsupported { throw ConcordCryptoError.unsupportedFormat }
    if kind == .legacy, total > maxLegacyBytes { throw ConcordCryptoError.tooLarge }

    let files = FileManager.default
    try? files.removeItem(at: output)
    guard
      files.createFile(
        atPath: output.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete])
    else { throw ConcordCryptoError.invalidInput }
    var finished = false
    defer { if !finished { try? files.removeItem(at: output) } }
    let writer = try FileHandle(forWritingTo: output)
    defer { try? writer.close() }

    switch kind {
    case .legacy:
      try reader.seek(toOffset: 0)
      let blob = try reader.readToEnd() ?? Data()
      // A damaged chunked envelope also lands here; either way it fails authentication.
      guard blob.count >= ConcordCrypto.ivLength + ConcordCrypto.tagLength else {
        throw ConcordCryptoError.authenticationFailed
      }
      try writer.write(contentsOf: try ConcordCrypto.open(blob, key: key))
    case .chunked(let header):
      var offset = Int64(headerLength)
      for index in 0..<header.totalChunks {
        let sealedLength =
          index == header.totalChunks - 1
          ? total - offset - Int64(ConcordCrypto.ivLength)
          : budget(version: header.version, chunkSize: Int64(header.chunkSize), index: index)
            + Int64(ConcordCrypto.tagLength)
        guard sealedLength >= Int64(ConcordCrypto.tagLength) else {
          throw ConcordCryptoError.authenticationFailed
        }
        try reader.seek(toOffset: UInt64(offset))
        let iv = try reader.read(upToCount: ConcordCrypto.ivLength) ?? Data()
        let sealed = try reader.read(upToCount: Int(sealedLength)) ?? Data()
        offset += Int64(ConcordCrypto.ivLength) + sealedLength
        let plaintext: Data
        do {
          let box = try AES.GCM.SealedBox(
            nonce: AES.GCM.Nonce(data: iv), ciphertext: sealed.dropLast(ConcordCrypto.tagLength),
            tag: sealed.suffix(ConcordCrypto.tagLength))
          plaintext = try AES.GCM.open(box, using: key, authenticating: aad(header, index: index))
        } catch {
          throw ConcordCryptoError.authenticationFailed
        }
        try writer.write(contentsOf: plaintext)
      }
    case .unsupported:
      throw ConcordCryptoError.unsupportedFormat
    }
    finished = true
  }

  /// Dormant ADR-0051 attachment-v4 reader. Strict geometry + canonical attachment-v4 AAD per chunk.
  /// Never falls back to legacy/v2/v3 on failure.
  public static func decryptV4(
    at input: URL, to output: URL, key: SymmetricKey, baseContext: ConcordNonmediaV1.AttachmentV4Base
  ) throws {
    guard key.bitCount == ConcordCrypto.keyLength * 8 else { throw ConcordCryptoError.invalidInput }
    let reader = try FileHandle(forReadingFrom: input)
    defer { try? reader.close() }
    let total = try Int64(reader.seekToEnd())
    try reader.seek(toOffset: 0)
    let head = [UInt8](try reader.read(upToCount: headerLength) ?? Data())
    guard head.count == headerLength, head[0] == 0x43, head[1] == 0x56, head[2] == 4, head[3] == 0
    else { throw ConcordCryptoError.unsupportedFormat }
    let size = be32(head, 4)
    let chunks = be32(head, 8)
    guard Int64(size) == chunkSize, (1...maxChunks).contains(Int64(chunks)) else {
      throw ConcordCryptoError.unsupportedFormat
    }
    let body = total - Int64(headerLength) - Int64(chunkOverhead) * Int64(chunks)
    guard body >= 1, chunkCount(version: 4, chunkSize: Int64(size), plaintext: body) == Int64(chunks)
    else { throw ConcordCryptoError.unsupportedFormat }
    let fileNonceB64 = Data(head[12..<28]).base64EncodedString()

    let files = FileManager.default
    try? files.removeItem(at: output)
    guard
      files.createFile(
        atPath: output.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete])
    else { throw ConcordCryptoError.invalidInput }
    var finished = false
    defer { if !finished { try? files.removeItem(at: output) } }
    let writer = try FileHandle(forWritingTo: output)
    defer { try? writer.close() }

    var offset = Int64(headerLength)
    for index in 0..<chunks {
      let sealedLength =
        index == chunks - 1
        ? total - offset - Int64(ConcordCrypto.ivLength)
        : budget(version: 4, chunkSize: Int64(size), index: index) + Int64(ConcordCrypto.tagLength)
      guard sealedLength >= Int64(ConcordCrypto.tagLength) else {
        throw ConcordCryptoError.authenticationFailed
      }
      try reader.seek(toOffset: UInt64(offset))
      let iv = try reader.read(upToCount: ConcordCrypto.ivLength) ?? Data()
      let sealed = try reader.read(upToCount: Int(sealedLength)) ?? Data()
      offset += Int64(ConcordCrypto.ivLength) + sealedLength
      let contextFields: [Any] = [
        baseContext.realm, baseContext.scope, baseContext.scopeId, baseContext.fileId,
        baseContext.uploaderId, baseContext.keyEpoch, fileNonceB64, 0,
        Int64(index), Int64(chunks), Int64(size),
      ]
      let aad = try ConcordNonmediaV1.encodeContext(tag: "attachment-v4", fields: contextFields)
      let plaintext: Data
      do {
        let box = try AES.GCM.SealedBox(
          nonce: AES.GCM.Nonce(data: iv), ciphertext: sealed.dropLast(ConcordCrypto.tagLength),
          tag: sealed.suffix(ConcordCrypto.tagLength))
        plaintext = try AES.GCM.open(box, using: key, authenticating: aad)
      } catch {
        throw ConcordCryptoError.authenticationFailed
      }
      try writer.write(contentsOf: plaintext)
    }
    finished = true
  }
}

/// Minimal strict DER for the two fixed WebCrypto key structures. Not a general ASN.1 parser.
enum DER {
  static func length(_ count: Int) -> Data {
    if count < 0x80 { return Data([UInt8(count)]) }
    var bytes: [UInt8] = []
    var value = count
    while value > 0 {
      bytes.insert(UInt8(value & 0xff), at: 0)
      value >>= 8
    }
    return Data([0x80 | UInt8(bytes.count)] + bytes)
  }

  static func element(_ tag: UInt8, _ content: Data) -> Data {
    Data([tag]) + length(content.count) + content
  }

  static func sequence(_ content: Data) -> Data { element(0x30, content) }

  struct Reader {
    private let data: Data
    private var offset: Int

    init(_ data: Data) {
      // Rebased copy so offsets start at 0. Zeroing key bytes in Swift is best-effort: this copy,
      // like the CFData the Security framework keeps, is not wiped.
      self.data = Data(data)
      self.offset = 0
    }

    private mutating func byte() throws -> UInt8 {
      guard offset < data.count else { throw ConcordCryptoError.invalidInput }
      defer { offset += 1 }
      return data[data.startIndex + offset]
    }

    private mutating func readLength() throws -> Int {
      let first = try byte()
      if first < 0x80 { return Int(first) }
      let count = Int(first & 0x7f)
      // Definite, minimal lengths only; three bytes is far above any 4096-bit key.
      guard count >= 1, count <= 3 else { throw ConcordCryptoError.invalidInput }
      var value = 0
      for index in 0..<count {
        let next = try byte()
        if index == 0, next == 0 { throw ConcordCryptoError.invalidInput }
        value = (value << 8) | Int(next)
      }
      guard value >= 0x80 else { throw ConcordCryptoError.invalidInput }
      return value
    }

    /// Returns the element's content, or the whole encoded element when `raw` is set.
    mutating func readElement(_ tag: UInt8, raw: Bool = false) throws -> Data {
      let start = offset
      guard try byte() == tag else { throw ConcordCryptoError.invalidInput }
      let count = try readLength()
      guard count <= data.count - offset else { throw ConcordCryptoError.invalidInput }
      let contentStart = data.startIndex + offset
      offset += count
      return raw
        ? data.subdata(in: (data.startIndex + start)..<(data.startIndex + offset))
        : data.subdata(in: contentStart..<(contentStart + count))
    }

    mutating func readSequence() throws -> Reader {
      Reader(try readElement(0x30))
    }

    func finish() throws {
      guard offset == data.count else { throw ConcordCryptoError.invalidInput }
    }
  }
}

/// Account-Key Authority v1 native crypto primitives (Hosted ADR-0045).
/// Zero raw private keys, ECDH shared secrets, or HKDF keys ever leave native code.
public enum ConcordAuthorityCrypto {
  static let p384PointLength = 97
  static let p384SigLength = 96
  static let p384ScalarLength = 48
  static let sha384Length = 48
  static let sha512Length = 64
  static let rsaEkSpkiLength = 550
  static let rsaPssSigLength = 512
  static let wrapNonceLength = 12
  static let wrapTagLength = 16
  static let maxWrapCiphertextLength = 4096
  static let maxWrapPlaintextLength = 4080
  static let canonicalP384Pkcs8Length = 185
  static let p384SpkiLength = 120

  static let wrapInfoPrefix = Data("concord-device-wrap/v1\0".utf8)
  static let rootCheckPrefix = Data("concord-device-secrets-check/v1\0".utf8)

  static let ekHdr = Data([
    0x30, 0x82, 0x02, 0x22, 0x30, 0x0d, 0x06, 0x09,
    0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01,
    0x01, 0x05, 0x00, 0x03, 0x82, 0x02, 0x0f, 0x00,
    0x30, 0x82, 0x02, 0x0a, 0x02, 0x82, 0x02, 0x01,
    0x00,
  ])
  static let ekTrl = Data([0x02, 0x03, 0x01, 0x00, 0x01])

  /// Canonical RFC 5480 SPKI prefix for id-ecPublicKey + secp384r1 + 97-byte uncompressed point.
  static let p384SpkiPrefix = Data([
    0x30, 0x76, 0x30, 0x10, 0x06, 0x07, 0x2a, 0x86,
    0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x05, 0x2b,
    0x81, 0x04, 0x00, 0x22, 0x03, 0x62, 0x00,
  ])

  /// Canonical RFC 5958+5915 185-byte P-384 PKCS#8 PrivateKeyInfo (omits [0] params, includes [1] publicKey).
  static let p384Pkcs8Prefix = Data([
    0x30, 0x81, 0xb6, 0x02, 0x01, 0x00, 0x30, 0x10,
    0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02,
    0x01, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x22,
    0x04, 0x81, 0x9e, 0x30, 0x81, 0x9b, 0x02, 0x01,
    0x01, 0x04, 0x30,
  ])
  static let p384Pkcs8PubTag = Data([0xa1, 0x64, 0x03, 0x62, 0x00])

  private static let uuidRegex = try! NSRegularExpression(
    pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

  public static func isCanonicalUUID(_ value: String) -> Bool {
    let range = NSRange(value.startIndex..<value.endIndex, in: value)
    return uuidRegex.firstMatch(in: value, options: [], range: range) != nil
  }

  public static func constantTimeEqual(_ lhs: Data, _ rhs: Data) -> Bool {
    guard lhs.count == rhs.count else { return false }
    var diff: UInt8 = 0
    for (a, b) in zip(lhs, rhs) {
      diff |= a ^ b
    }
    return diff == 0
  }

  public static func decodeCanonicalBase64(_ base64: String, allowEmpty: Bool = false) throws -> Data {
    if base64.isEmpty {
      if allowEmpty { return Data() }
      throw ConcordCryptoError.invalidInput
    }
    guard let decoded = Data(base64Encoded: base64),
      decoded.base64EncodedString() == base64
    else {
      throw ConcordCryptoError.invalidInput
    }
    return decoded
  }

  public static func sha384(_ data: Data) -> Data {
    Data(SHA384.hash(data: data))
  }

  public static func sha512(_ data: Data) -> Data {
    Data(SHA512.hash(data: data))
  }

  public static func validateRsa4096EkSpki(_ spki: Data) -> Bool {
    guard spki.count == rsaEkSpkiLength,
      spki.prefix(33) == ekHdr,
      spki.suffix(5) == ekTrl,
      (spki[spki.startIndex + 33] & 0x80) != 0
    else {
      return false
    }
    guard let pubKey = try? ConcordCrypto.publicKey(spki: spki),
      let reexported = try? ConcordCrypto.spki(publicKey: pubKey)
    else {
      return false
    }
    return reexported == spki
  }

  /// Validates an uncompressed 97-byte P-384 point and returns SHA-384 of its canonical 120B SPKI DER.
  public static func p384TlsPin(_ point: Data) throws -> Data {
    guard point.count == p384PointLength, point[point.startIndex] == 0x04 else {
      throw ConcordCryptoError.invalidInput
    }
    let key: P384.Signing.PublicKey
    do {
      key = try P384.Signing.PublicKey(x963Representation: point)
    } catch {
      throw ConcordCryptoError.invalidInput
    }
    let der = key.derRepresentation
    guard der.count == p384SpkiLength,
      der.prefix(23) == p384SpkiPrefix,
      der.suffix(p384PointLength) == point
    else {
      throw ConcordCryptoError.invalidInput
    }
    return sha384(der)
  }

  /// ECDSA P-384 / SHA-384 verification over raw message bytes with 96-byte IEEE P1363 r || s.
  public static func verifyP384Signature(point: Data, message: Data, signature: Data) -> Bool {
    guard point.count == p384PointLength, point[point.startIndex] == 0x04,
      signature.count == p384SigLength
    else {
      return false
    }
    guard let publicKey = try? P384.Signing.PublicKey(x963Representation: point),
      let sig = try? P384.Signing.ECDSASignature(rawRepresentation: signature)
    else {
      return false
    }
    return publicKey.isValidSignature(sig, for: message)
  }

  /// Legacy RSA-PSS (SHA-256, MGF1-SHA-256, saltLen=32) signing with a 4096-bit EK private key.
  public static func signRsaPssSha256(privateKey: SecKey, message: Data) throws -> Data {
    var error: Unmanaged<CFError>?
    guard
      let signature = SecKeyCreateSignature(
        privateKey,
        .rsaSignatureMessagePSSSHA256,
        message as CFData,
        &error
      ) as Data?,
      signature.count == rsaPssSigLength
    else {
      throw ConcordCryptoError.invalidInput
    }
    return signature
  }

  /// Legacy RSA-PSS (SHA-256, MGF1-SHA-256, saltLen=32) against a canonical 550B EK SPKI.
  public static func verifyRsaPssSha256(spki: Data, message: Data, signature: Data) -> Bool {
    guard validateRsa4096EkSpki(spki), signature.count == rsaPssSigLength else {
      return false
    }
    guard let publicKey = try? ConcordCrypto.publicKey(spki: spki) else {
      return false
    }
    var error: Unmanaged<CFError>?
    return SecKeyVerifySignature(
      publicKey,
      .rsaSignatureMessagePSSSHA256,
      message as CFData,
      signature as CFData,
      &error
    )
  }

  /// Parses strict canonical 185-byte P-384 PKCS#8 into (scalar d [48B], embedded public point Q [97B]).
  public static func parseCanonicalP384Pkcs8(_ der: Data) throws -> (scalar: Data, publicPoint: Data) {
    guard der.count == canonicalP384Pkcs8Length else {
      throw ConcordCryptoError.authenticationFailed
    }
    let s = der.startIndex
    guard der[s..<(s + 35)] == p384Pkcs8Prefix,
      der[(s + 83)..<(s + 88)] == p384Pkcs8PubTag,
      der[s + 88] == 0x04
    else {
      throw ConcordCryptoError.authenticationFailed
    }
    let scalar = Data(der[(s + 35)..<(s + 83)])
    let pub = Data(der[(s + 88)..<(s + 185)])
    // Validate point is on curve and scalar is valid.
    guard (try? P384.Signing.PublicKey(x963Representation: pub)) != nil,
      (try? P384.Signing.PrivateKey(rawRepresentation: scalar)) != nil
    else {
      throw ConcordCryptoError.authenticationFailed
    }
    return (scalar, pub)
  }

  /// Encodes a P-384 signing private key to canonical 185-byte PKCS#8.
  public static func encodeCanonicalP384Pkcs8(_ key: P384.Signing.PrivateKey) -> Data {
    var scalar = key.rawRepresentation
    defer { scalar.resetBytes(in: 0..<scalar.count) }
    let pub = key.publicKey.x963Representation
    var out = Data()
    out.reserveCapacity(canonicalP384Pkcs8Length)
    out.append(p384Pkcs8Prefix)
    out.append(scalar)
    out.append(p384Pkcs8PubTag)
    out.append(pub)
    return out
  }

  /// Strict canonical JSON encoder for ["concord-account-authority",1,"device-secrets","<root>","<ek>"].
  public static func encodeDeviceSecrets(rootPkcs8: Data, ekPkcs8: Data) throws -> Data {
    let rootB64 = rootPkcs8.base64EncodedString()
    let ekB64 = ekPkcs8.base64EncodedString()
    let json = "[\"concord-account-authority\",1,\"device-secrets\",\"\(rootB64)\",\"\(ekB64)\"]"
    let data = Data(json.utf8)
    guard data.count <= maxWrapPlaintextLength else {
      throw ConcordCryptoError.invalidInput
    }
    return data
  }

  /// Strict canonical EN5 decoder for device-secrets. Re-encodes and compares byte-for-byte.
  public static func decodeDeviceSecrets(_ bytes: Data) throws -> (rootPkcs8: Data, ekPkcs8: Data) {
    guard bytes.count <= maxWrapPlaintextLength,
      let arr = try? JSONSerialization.jsonObject(with: bytes, options: []) as? [Any],
      arr.count == 5,
      let domain = arr[0] as? String, domain == "concord-account-authority",
      let verNum = arr[1] as? NSNumber,
      CFGetTypeID(verNum) != CFBooleanGetTypeID(),
      verNum.intValue == 1,
      let tag = arr[2] as? String, tag == "device-secrets",
      let rootB64 = arr[3] as? String,
      let ekB64 = arr[4] as? String
    else {
      throw ConcordCryptoError.authenticationFailed
    }
    var root = try decodeCanonicalBase64(rootB64, allowEmpty: true)
    var ek = try decodeCanonicalBase64(ekB64, allowEmpty: false)
    let canonical = try encodeDeviceSecrets(rootPkcs8: root, ekPkcs8: ek)
    guard constantTimeEqual(canonical, bytes) else {
      root.resetBytes(in: 0..<root.count)
      ek.resetBytes(in: 0..<ek.count)
      throw ConcordCryptoError.authenticationFailed
    }
    return (root, ek)
  }

  public static func wrapInfo(
    realmId: String, accountId: String, recipientDeviceId: String,
    epk: Data, recipientDkx: Data
  ) -> Data {
    var out = Data()
    out.append(wrapInfoPrefix)
    out.append(Data(realmId.utf8))
    out.append(Data(accountId.utf8))
    out.append(Data(recipientDeviceId.utf8))
    out.append(epk)
    out.append(recipientDkx)
    return out
  }

  public static func wrapAad(
    realmId: String, accountId: String, recipientDeviceId: String,
    deviceEntryDigest: Data, epk: Data, nonce: Data
  ) -> Data {
    var out = Data()
    out.append(Data(realmId.utf8))
    out.append(Data(accountId.utf8))
    out.append(Data(recipientDeviceId.utf8))
    out.append(deviceEntryDigest)
    out.append(epk)
    out.append(nonce)
    return out
  }

  static func sealWrapDeterministic(
    ephemeralKey: P384.KeyAgreement.PrivateKey,
    nonce: Data,
    realmId: String,
    accountId: String,
    recipientDeviceId: String,
    recipientDkx: Data,
    deviceEntryDigest: Data,
    rootPkcs8: Data,
    ekPkcs8: Data
  ) throws -> (epk: Data, nonce: Data, ciphertext: Data) {
    guard isCanonicalUUID(realmId), isCanonicalUUID(accountId), isCanonicalUUID(recipientDeviceId),
      deviceEntryDigest.count == sha384Length,
      recipientDkx.count == p384PointLength, recipientDkx[recipientDkx.startIndex] == 0x04,
      nonce.count == wrapNonceLength,
      !ekPkcs8.isEmpty
    else {
      throw ConcordCryptoError.invalidInput
    }
    let peerKey: P384.KeyAgreement.PublicKey
    do {
      peerKey = try P384.KeyAgreement.PublicKey(x963Representation: recipientDkx)
    } catch {
      throw ConcordCryptoError.invalidInput
    }
    let epk = ephemeralKey.publicKey.x963Representation
    var plaintext = try encodeDeviceSecrets(rootPkcs8: rootPkcs8, ekPkcs8: ekPkcs8)
    defer { plaintext.resetBytes(in: 0..<plaintext.count) }
    let info = wrapInfo(
      realmId: realmId, accountId: accountId, recipientDeviceId: recipientDeviceId,
      epk: epk, recipientDkx: recipientDkx)
    let aad = wrapAad(
      realmId: realmId, accountId: accountId, recipientDeviceId: recipientDeviceId,
      deviceEntryDigest: deviceEntryDigest, epk: epk, nonce: nonce)
    let shared = try ephemeralKey.sharedSecretFromKeyAgreement(with: peerKey)
    let symKey = shared.hkdfDerivedSymmetricKey(
      using: SHA384.self, salt: deviceEntryDigest, sharedInfo: info, outputByteCount: 32)
    let gcmNonce = try AES.GCM.Nonce(data: nonce)
    let sealed = try AES.GCM.seal(plaintext, using: symKey, nonce: gcmNonce, authenticating: aad)
    let ct = sealed.ciphertext + sealed.tag
    guard ct.count <= maxWrapCiphertextLength else {
      throw ConcordCryptoError.invalidInput
    }
    return (epk, nonce, ct)
  }

  public static func openWrapAndVerify(
    dkxPrivateKey: P384.KeyAgreement.PrivateKey,
    realmId: String,
    accountId: String,
    recipientDeviceId: String,
    deviceEntryDigest: Data,
    epk: Data,
    nonce: Data,
    ciphertext: Data,
    expectRoot: Bool,
    expectedRootPoint: Data?,
    expectedEkSpki: Data
  ) throws -> (ekPrivateKey: SecKey, rootPrivateKey: P384.Signing.PrivateKey?) {
    guard isCanonicalUUID(realmId), isCanonicalUUID(accountId), isCanonicalUUID(recipientDeviceId),
      deviceEntryDigest.count == sha384Length,
      epk.count == p384PointLength, epk[epk.startIndex] == 0x04,
      nonce.count == wrapNonceLength,
      ciphertext.count >= wrapTagLength, ciphertext.count <= maxWrapCiphertextLength,
      validateRsa4096EkSpki(expectedEkSpki)
    else {
      throw ConcordCryptoError.authenticationFailed
    }
    if expectRoot {
      guard let rp = expectedRootPoint, rp.count == p384PointLength, rp[rp.startIndex] == 0x04 else {
        throw ConcordCryptoError.authenticationFailed
      }
    }
    let peerEpk: P384.KeyAgreement.PublicKey
    let gcmNonce: AES.GCM.Nonce
    do {
      peerEpk = try P384.KeyAgreement.PublicKey(x963Representation: epk)
      gcmNonce = try AES.GCM.Nonce(data: nonce)
    } catch {
      throw ConcordCryptoError.authenticationFailed
    }
    let dkxPub = dkxPrivateKey.publicKey.x963Representation
    let info = wrapInfo(
      realmId: realmId, accountId: accountId, recipientDeviceId: recipientDeviceId,
      epk: epk, recipientDkx: dkxPub)
    let aad = wrapAad(
      realmId: realmId, accountId: accountId, recipientDeviceId: recipientDeviceId,
      deviceEntryDigest: deviceEntryDigest, epk: epk, nonce: nonce)
    var plaintext: Data
    do {
      let shared = try dkxPrivateKey.sharedSecretFromKeyAgreement(with: peerEpk)
      let symKey = shared.hkdfDerivedSymmetricKey(
        using: SHA384.self, salt: deviceEntryDigest, sharedInfo: info, outputByteCount: 32)
      let ctBody = ciphertext.dropLast(wrapTagLength)
      let tag = ciphertext.suffix(wrapTagLength)
      let box = try AES.GCM.SealedBox(nonce: gcmNonce, ciphertext: ctBody, tag: tag)
      plaintext = try AES.GCM.open(box, using: symKey, authenticating: aad)
    } catch {
      throw ConcordCryptoError.authenticationFailed
    }
    defer { plaintext.resetBytes(in: 0..<plaintext.count) }

    var (rootPkcs8, ekPkcs8) = try decodeDeviceSecrets(plaintext)
    defer {
      rootPkcs8.resetBytes(in: 0..<rootPkcs8.count)
      ekPkcs8.resetBytes(in: 0..<ekPkcs8.count)
    }
    // Check 2: root_pkcs8 present iff expectRoot.
    guard (rootPkcs8.isEmpty == !expectRoot), !ekPkcs8.isEmpty else {
      throw ConcordCryptoError.authenticationFailed
    }

    // Check 3 (root half): strict 185B canonical PKCS#8 + scalar-only sign proof under expectedRootPoint.
    var verifiedRoot: P384.Signing.PrivateKey?
    if expectRoot, let expectedRoot = expectedRootPoint {
      var parsed = try parseCanonicalP384Pkcs8(rootPkcs8)
      defer { parsed.scalar.resetBytes(in: 0..<parsed.scalar.count) }
      guard constantTimeEqual(parsed.publicPoint, expectedRoot) else {
        throw ConcordCryptoError.authenticationFailed
      }
      let rootKey: P384.Signing.PrivateKey
      do {
        rootKey = try P384.Signing.PrivateKey(rawRepresentation: parsed.scalar)
      } catch {
        throw ConcordCryptoError.authenticationFailed
      }
      let checkMsg = rootCheckPrefix + deviceEntryDigest
      guard let sig = try? rootKey.signature(for: checkMsg),
        verifyP384Signature(point: expectedRoot, message: checkMsg, signature: sig.rawRepresentation)
      else {
        throw ConcordCryptoError.authenticationFailed
      }
      verifiedRoot = rootKey
    }

    // Check 3 (EK half): canonical PKCS#8 re-export equality + RSA-OAEP-SHA256 probe round-trip.
    guard let ekPriv = try? ConcordCrypto.privateKey(pkcs8: ekPkcs8),
      var reexported = try? ConcordCrypto.pkcs8(privateKey: ekPriv)
    else {
      throw ConcordCryptoError.authenticationFailed
    }
    let pkcs8Match = constantTimeEqual(reexported, ekPkcs8)
    reexported.resetBytes(in: 0..<reexported.count)
    guard pkcs8Match else {
      throw ConcordCryptoError.authenticationFailed
    }
    guard let ekPub = try? ConcordCrypto.publicKey(spki: expectedEkSpki) else {
      throw ConcordCryptoError.authenticationFailed
    }
    var probe = try ConcordCrypto.randomBytes(32)
    defer { probe.resetBytes(in: 0..<probe.count) }
    var err: Unmanaged<CFError>?
    guard let probeCt = SecKeyCreateEncryptedData(
      ekPub, .rsaEncryptionOAEPSHA256, probe as CFData, &err) as Data?,
      var probeOut = SecKeyCreateDecryptedData(
        ekPriv, .rsaEncryptionOAEPSHA256, probeCt as CFData, &err) as Data?
    else {
      throw ConcordCryptoError.authenticationFailed
    }
    defer { probeOut.resetBytes(in: 0..<probeOut.count) }
    guard constantTimeEqual(probe, probeOut) else {
      throw ConcordCryptoError.authenticationFailed
    }
    return (ekPriv, verifiedRoot)
  }
}
