import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// Keeps the unlocked identity key (and optionally its paired preferences key) in the Keychain
/// behind Face ID / Touch ID, so a returning user skips Argon2id unlock. The item is device-only
/// and bound to the current biometric set: re-enrolling a face or finger makes it unreadable, and
/// nothing reads it without the user.
///
/// Format:
/// - v1 (legacy): raw DER PKCS#8 bytes (always begins with ASN.1 SEQUENCE tag 0x30)
/// - v2 (bundle): 0x02 || rawPreferencesKey[32] || pkcs8Bytes[...]
public struct ConcordKeychain {
  static let bundleVersion: UInt8 = 0x02
  let service: String

  public init(service: String = "com.concordvoice.identity") {
    self.service = service
  }

  static func encodeBundle(pkcs8: Data, preferencesKey: SymmetricKey?) -> Data {
    guard let preferencesKey else { return pkcs8 }
    let prefsBytes = preferencesKey.withUnsafeBytes { Data($0) }
    return Data([bundleVersion]) + prefsBytes + pkcs8
  }

  static func decodeBundle(_ data: Data) throws -> (pkcs8: Data, preferencesKey: SymmetricKey?) {
    guard let first = data.first else { throw ConcordCryptoError.keychainFailure }
    if first == bundleVersion {
      guard data.count > 1 + ConcordCrypto.keyLength else {
        throw ConcordCryptoError.keychainFailure
      }
      var prefs = Data(data[data.startIndex + 1..<(data.startIndex + 1 + ConcordCrypto.keyLength)])
      defer { prefs.resetBytes(in: 0..<prefs.count) }
      let pkcs8 = Data(data[(data.startIndex + 1 + ConcordCrypto.keyLength)...])
      return (pkcs8, SymmetricKey(data: prefs))
    }
    if first == 0x30 {
      return (data, nil)
    }
    throw ConcordCryptoError.keychainFailure
  }

  public func save(_ privateKey: SecKey, account: String) throws {
    try saveBundle(privateKey, preferencesKey: nil, account: account)
  }

  public func saveBundle(_ privateKey: SecKey, preferencesKey: SymmetricKey?, account: String) throws {
    var pkcs8 = try ConcordCrypto.pkcs8(privateKey: privateKey)
    defer { pkcs8.resetBytes(in: 0..<pkcs8.count) }
    var payload = Self.encodeBundle(pkcs8: pkcs8, preferencesKey: preferencesKey)
    defer { payload.resetBytes(in: 0..<payload.count) }
    var error: Unmanaged<CFError>?
    guard
      let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .biometryCurrentSet, &error)
    else { throw ConcordCryptoError.keychainFailure }
    try delete(account: account)
    let status = SecItemAdd(
      [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: service,
        kSecAttrAccount: account,
        kSecAttrAccessControl: access,
        kSecValueData: payload,
      ] as CFDictionary, nil)
    guard status == errSecSuccess else { throw Self.error(status) }
  }

  /// With allowUI false the read must fail rather than prompt; callers use that to prove the
  /// item cannot be read silently.
  public func load(account: String, reason: String, allowUI: Bool = true) throws -> SecKey {
    try loadBundle(account: account, reason: reason, allowUI: allowUI).privateKey
  }

  public func loadBundle(account: String, reason: String, allowUI: Bool = true) throws
    -> (privateKey: SecKey, preferencesKey: SymmetricKey?)
  {
    let context = LAContext()
    context.localizedReason = reason
    context.interactionNotAllowed = !allowUI
    var result: CFTypeRef?
    let status = SecItemCopyMatching(
      [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: service,
        kSecAttrAccount: account,
        kSecReturnData: true,
        kSecUseAuthenticationContext: context,
      ] as CFDictionary, &result)
    guard status == errSecSuccess, var payload = result as? Data else { throw Self.error(status) }
    defer { payload.resetBytes(in: 0..<payload.count) }
    var decoded = try Self.decodeBundle(payload)
    defer { decoded.pkcs8.resetBytes(in: 0..<decoded.pkcs8.count) }
    let privateKey = try ConcordCrypto.privateKey(pkcs8: decoded.pkcs8)
    return (privateKey, decoded.preferencesKey)
  }

  public func delete(account: String) throws {
    let status = SecItemDelete(
      [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account]
        as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw Self.error(status) }
  }

  static func error(_ status: OSStatus) -> ConcordCryptoError {
    switch status {
    case errSecItemNotFound: return .notFound
    case errSecUserCanceled: return .userCancelled
    case errSecInteractionNotAllowed: return .interactionNotAllowed
    case errSecAuthFailed: return .authenticationFailed
    default: return .keychainFailure
    }
  }
}

/// Keeps the signed-in session record (server, machine id, refresh token, session and user ids,
/// and optional ADR-0050 bindingKeyId) so the app resumes after a relaunch. Device-only and
/// readable after first unlock, without a prompt: the record alone opens no messages, because the
/// identity key stays behind Face ID in ConcordKeychain.
public struct ConcordSessionKeychain {
  let service: String
  let account = "session"

  public init(service: String = "com.concordvoice.session") {
    self.service = service
  }

  /// Updates in place, so a failed write leaves the previous record rather than none.
  public func save(_ record: String) throws {
    let query =
      [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account]
      as CFDictionary
    var status = SecItemUpdate(query, [kSecValueData: Data(record.utf8)] as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(
        [
          kSecClass: kSecClassGenericPassword,
          kSecAttrService: service,
          kSecAttrAccount: account,
          kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
          kSecValueData: Data(record.utf8),
        ] as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw ConcordKeychain.error(status) }
  }

  /// Nil when nothing is stored.
  public func load() throws -> String? {
    var result: CFTypeRef?
    let status = SecItemCopyMatching(
      [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: service,
        kSecAttrAccount: account,
        kSecReturnData: true,
      ] as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data,
      let record = String(data: data, encoding: .utf8)
    else { throw ConcordKeychain.error(status) }
    return record
  }

  public func delete() throws {
    let status = SecItemDelete(
      [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account]
        as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw ConcordKeychain.error(status)
    }
  }
}

/// ADR-0050: Hardware-backed P-256 ECDSA session-binding keys (signing-only, never ECDH or
/// encryption). Stored with kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly and NO biometric
/// prompt so background token refreshes succeed while locked. Software P-256 is never minted.
public struct ConcordSessionBindingStore {
  static let maxProofLength = 2048
  let service: String

  public init(service: String = "com.concordvoice.dpop") {
    self.service = service
  }

  static func jwkThumbprint(rawPublicKey64: Data) throws -> (x: String, y: String, jkt: String) {
    guard rawPublicKey64.count == 64 else { throw ConcordCryptoError.ecFailure }
    let x = Data(rawPublicKey64.prefix(32)).base64URLEncodedWithoutPadding
    let y = Data(rawPublicKey64.suffix(32)).base64URLEncodedWithoutPadding
    let canonical = "{\"crv\":\"P-256\",\"kty\":\"EC\",\"x\":\"\(x)\",\"y\":\"\(y)\"}"
    let jkt = Data(SHA256.hash(data: Data(canonical.utf8))).base64URLEncodedWithoutPadding
    return (x, y, jkt)
  }

  static func validateDPoPTarget(method: String, url: String) throws {
    guard method == "POST",
      let parsed = URLComponents(string: url),
      let scheme = parsed.scheme,
      let host = parsed.host, !host.isEmpty,
      scheme == "https" || (scheme == "http" && (host == "localhost" || host == "127.0.0.1")),
      parsed.user == nil, parsed.password == nil,
      parsed.query == nil, parsed.fragment == nil,
      !url.contains("?"), !url.contains("#"),
      !url.unicodeScalars.contains(where: { $0.value < 0x20 || $0 == "\"" || $0 == "\\" })
    else { throw ConcordCryptoError.invalidInput }
  }

  /// Internal formatter shared with unit tests on iOS Simulator where Secure Enclave is absent.
  static func formatDPoPProof(
    rawPublicKey64: Data, method: String, url: String, refreshToken: String?, iatSeconds: Int64,
    jti: String, sign: (Data) throws -> Data
  ) throws -> String {
    try validateDPoPTarget(method: method, url: url)
    guard !jti.isEmpty, jti.count <= 64 else { throw ConcordCryptoError.invalidInput }
    let (x, y, _) = try jwkThumbprint(rawPublicKey64: rawPublicKey64)
    let headerObj: [String: Any] = [
      "typ": "dpop+jwt",
      "alg": "ES256",
      "jwk": ["kty": "EC", "crv": "P-256", "x": x, "y": y],
    ]
    var claimsObj: [String: Any] = [
      "jti": jti,
      "htm": method,
      "htu": url,
      "iat": iatSeconds,
    ]
    if let refreshToken {
      claimsObj["rth"] = Data(SHA256.hash(data: Data(refreshToken.utf8)))
        .base64URLEncodedWithoutPadding
    }
    let headerData = try JSONSerialization.data(
      withJSONObject: headerObj, options: [.sortedKeys, .withoutEscapingSlashes])
    let claimsData = try JSONSerialization.data(
      withJSONObject: claimsObj, options: [.sortedKeys, .withoutEscapingSlashes])
    let signingInput =
      "\(headerData.base64URLEncodedWithoutPadding).\(claimsData.base64URLEncodedWithoutPadding)"
    let signature = try sign(Data(signingInput.utf8))
    guard signature.count == 64 else { throw ConcordCryptoError.ecFailure }
    let proof = "\(signingInput).\(signature.base64URLEncodedWithoutPadding)"
    guard proof.count <= maxProofLength else { throw ConcordCryptoError.ecFailure }
    return proof
  }

  public func createKey() throws -> (keyId: String, jwkThumbprint: String) {
    guard SecureEnclave.isAvailable else { throw ConcordCryptoError.noSecureHardware }
    let privateKey: SecureEnclave.P256.Signing.PrivateKey
    do {
      privateKey = try SecureEnclave.P256.Signing.PrivateKey()
    } catch {
      throw ConcordCryptoError.noSecureHardware
    }
    let (_, _, jkt) = try Self.jwkThumbprint(rawPublicKey64: privateKey.publicKey.rawRepresentation)
    let keyId = UUID().uuidString
    let status = SecItemAdd(
      [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: service,
        kSecAttrAccount: keyId,
        kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        kSecValueData: privateKey.dataRepresentation,
      ] as CFDictionary, nil)
    guard status == errSecSuccess else { throw ConcordKeychain.error(status) }
    return (keyId, jkt)
  }

  public func signProof(
    keyId: String, method: String, url: String, refreshToken: String?, iatSeconds: Int64?
  ) throws -> String {
    guard UUID(uuidString: keyId)?.uuidString == keyId else {
      throw ConcordCryptoError.invalidInput
    }
    guard SecureEnclave.isAvailable else { throw ConcordCryptoError.noSecureHardware }
    var result: CFTypeRef?
    let status = SecItemCopyMatching(
      [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: service,
        kSecAttrAccount: keyId,
        kSecReturnData: true,
      ] as CFDictionary, &result)
    guard status == errSecSuccess, let dataRep = result as? Data else {
      throw ConcordKeychain.error(status)
    }
    let privateKey: SecureEnclave.P256.Signing.PrivateKey
    do {
      privateKey = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: dataRep)
    } catch {
      throw ConcordCryptoError.ecFailure
    }
    let iat = iatSeconds ?? Int64(Date().timeIntervalSince1970)
    let jti = UUID().uuidString.lowercased()
    return try Self.formatDPoPProof(
      rawPublicKey64: privateKey.publicKey.rawRepresentation,
      method: method,
      url: url,
      refreshToken: refreshToken,
      iatSeconds: iat,
      jti: jti
    ) { input in
      do {
        return try privateKey.signature(for: input).rawRepresentation
      } catch {
        throw ConcordCryptoError.ecFailure
      }
    }
  }

  public func deleteKey(keyId: String) throws {
    guard UUID(uuidString: keyId)?.uuidString == keyId else {
      throw ConcordCryptoError.invalidInput
    }
    let status = SecItemDelete(
      [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: keyId]
        as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw ConcordKeychain.error(status)
    }
  }

  public func deleteAllKeys() throws {
    let status = SecItemDelete(
      [kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw ConcordKeychain.error(status)
    }
  }
}
