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
    guard status == errSecSuccess, let data = result as? Data else {
      throw ConcordKeychain.error(status)
    }
    // Damaged bytes reach the caller, whose parser then reports a damaged record.
    return String(decoding: data, as: UTF8.self)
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

/// Abstract backing store for ConcordAuthorityStore so hostless XCTest runs with an in-memory store.
public protocol ConcordAuthorityBacking {
  func readKey() throws -> Data?
  func writeKey(_ key: Data) throws
  func readHeader(account: String) throws -> Data?
  func writeHeader(account: String, data: Data) throws
  func readBlob(account: String, slot: Int) throws -> Data?
  func writeBlob(account: String, slot: Int, data: Data) throws
  func readHighWater(realmKey: String) throws -> Data?
  func writeHighWater(realmKey: String, data: Data) throws
  func clearAll() throws
}

public struct ConcordAuthorityKeychainBacking: ConcordAuthorityBacking {
  let keyService = "com.concordvoice.authority.key"
  let keyAccount = "master-sealing-key"
  let headService = "com.concordvoice.authority.heads"
  let hwService = "com.concordvoice.authority.hw"
  let directory: URL

  public init(
    directory: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("concord-authority", isDirectory: true)
  ) {
    self.directory = directory
  }

  private func keychainRead(service: String, account: String) throws -> Data? {
    var result: CFTypeRef?
    let status = SecItemCopyMatching(
      [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: service,
        kSecAttrAccount: account,
        kSecReturnData: true,
      ] as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data else {
      throw ConcordCryptoError.headTampered
    }
    return data
  }

  private func keychainWrite(service: String, account: String, data: Data) throws {
    let query: [CFString: Any] = [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: service,
      kSecAttrAccount: account,
    ]
    let updateStatus = SecItemUpdate(query as CFDictionary, [kSecValueData: data] as CFDictionary)
    if updateStatus == errSecSuccess { return }
    if updateStatus != errSecItemNotFound { throw ConcordKeychain.error(updateStatus) }
    var add = query
    add[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    add[kSecValueData] = data
    let addStatus = SecItemAdd(add as CFDictionary, nil)
    guard addStatus == errSecSuccess else { throw ConcordKeychain.error(addStatus) }
  }

  private func ensureDirectory() throws {
    let fm = FileManager.default
    var isDir: ObjCBool = false
    if !fm.fileExists(atPath: directory.path, isDirectory: &isDir) {
      try fm.createDirectory(at: directory, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      var mutable = directory
      try mutable.setResourceValues(values)
    }
  }

  private func blobURL(account: String, slot: Int) -> URL {
    directory.appendingPathComponent("head-\(account)-\(slot).bin")
  }

  public func readKey() throws -> Data? {
    try keychainRead(service: keyService, account: keyAccount)
  }

  public func writeKey(_ key: Data) throws {
    try keychainWrite(service: keyService, account: keyAccount, data: key)
  }

  public func readHeader(account: String) throws -> Data? {
    try keychainRead(service: headService, account: account)
  }

  public func writeHeader(account: String, data: Data) throws {
    try keychainWrite(service: headService, account: account, data: data)
  }

  public func readBlob(account: String, slot: Int) throws -> Data? {
    let url = blobURL(account: account, slot: slot)
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    do {
      return try Data(contentsOf: url)
    } catch {
      throw ConcordCryptoError.headTampered
    }
  }

  public func writeBlob(account: String, slot: Int, data: Data) throws {
    try ensureDirectory()
    let url = blobURL(account: account, slot: slot)
    try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var mutable = url
    try mutable.setResourceValues(values)
  }

  public func readHighWater(realmKey: String) throws -> Data? {
    try keychainRead(service: hwService, account: realmKey)
  }

  public func writeHighWater(realmKey: String, data: Data) throws {
    try keychainWrite(service: hwService, account: realmKey, data: data)
  }

  public func clearAll() throws {
    for service in [headService, hwService, keyService] {
      SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
    }
    try? FileManager.default.removeItem(at: directory)
  }
}

public struct StoredAuthorityHead: Equatable {
  public let chainHeadBase64: String
  public let deviceHeadBase64: String?
  public let everEnrolled: Bool
  public let pinBase64: String
  public let acceptedPinBase64: String
}

public struct RealmHighWater: Equatable {
  public let gen: Int64
  public let serial: Int64
  public let minValid: Int64
}

/// Hybrid integrity-protected monotonic authority store for iOS.
/// Keychain holds the master AES-256-GCM key and compact commit header; encrypted blobs live in
/// excluded Application Support files. Tampered or missing paired blobs ALWAYS throw .headTampered
/// and are NEVER deleted.
public final class ConcordAuthorityStore {
  static let formatVersion: UInt8 = 0x01
  private let backing: ConcordAuthorityBacking

  public init(backing: ConcordAuthorityBacking = ConcordAuthorityKeychainBacking()) {
    self.backing = backing
  }

  private struct CommitHeader: Codable {
    let v: Int
    let blob_slot: Int
    let realm_id: String
    let account_id: String
    let chain_seq: Int64
    let chain_head_entry_b64: String
    let chain_blob_sha384_b64: String
    let has_device_head: Bool
    let device_seq: Int64
    let device_head_entry_b64: String
    let device_blob_sha384_b64: String
    let ever_enrolled: Bool
    let pin_b64: String
    let accepted_pin_b64: String
  }

  private struct BlobPayload: Codable {
    let chain_head_b64: String
    let device_head_b64: String
  }

  private struct HighWaterRecord: Codable {
    let v: Int
    let realm_id: String
    let gen: Int64
    let serial: Int64
    let min_valid: Int64
  }

  private struct ParsedChainMeta {
    let seq: Int64
    let entryB64: String
    let blobSha384B64: String
  }

  private struct ParsedDeviceMeta {
    let seq: Int64
    let entryB64: String
    let blobSha384B64: String
  }

  private static func sha256Hex(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  private static func accountKey(realmId: String, accountId: String) -> String {
    sha256Hex("\(realmId):\(accountId)")
  }

  private static func headAad(realmId: String, accountId: String) -> Data {
    Data("concord-authority-head-v1\0\(realmId)\0\(accountId)".utf8)
  }

  private static func parseExactInt64(_ value: Any) -> Int64? {
    guard let num = value as? NSNumber,
      CFGetTypeID(num) != CFBooleanGetTypeID(),
      num.doubleValue.isFinite,
      Double(num.int64Value) == num.doubleValue
    else {
      return nil
    }
    return num.int64Value
  }

  private static func parseChainHeadMeta(
    chainHeadBytes: Data, realmId: String, accountId: String
  ) throws -> ParsedChainMeta {
    guard let arr = try? JSONSerialization.jsonObject(with: chainHeadBytes, options: []) as? [Any],
      arr.count == 16,
      let domain = arr[0] as? String, domain == "concord-account-authority",
      let ver = parseExactInt64(arr[1]), ver == 1,
      let tag = arr[2] as? String, tag == "chain-head",
      let r = arr[3] as? String, r == realmId,
      let a = arr[4] as? String, a == accountId,
      let headResultB64 = arr[5] as? String,
      let seqIndex = arr[12] as? [Any]
    else {
      throw ConcordCryptoError.invalidInput
    }
    let seqIndexLen = Int64(seqIndex.count)
    let blobDigest = ConcordAuthorityCrypto.sha384(chainHeadBytes).base64EncodedString()
    if headResultB64.isEmpty {
      guard seqIndexLen == 0 else { throw ConcordCryptoError.invalidInput }
      return ParsedChainMeta(seq: 0, entryB64: "", blobSha384B64: blobDigest)
    }
    let headResultBytes = try ConcordAuthorityCrypto.decodeCanonicalBase64(headResultB64)
    guard let resArr = try? JSONSerialization.jsonObject(with: headResultBytes, options: []) as? [Any],
      resArr.count == 27,
      let rDomain = resArr[0] as? String, rDomain == "concord-account-authority",
      let rVer = parseExactInt64(resArr[1]), rVer == 1,
      let rTag = resArr[2] as? String, rTag == "result",
      let rRealm = resArr[3] as? String, rRealm == realmId,
      let rAcct = resArr[4] as? String, rAcct == accountId,
      let resSeq = parseExactInt64(resArr[9]),
      resSeq >= 1, resSeq == seqIndexLen
    else {
      throw ConcordCryptoError.invalidInput
    }
    let entryDigest = ConcordAuthorityCrypto.sha384(headResultBytes).base64EncodedString()
    return ParsedChainMeta(seq: seqIndexLen, entryB64: entryDigest, blobSha384B64: blobDigest)
  }

  private static func parseDeviceHeadMeta(
    deviceHeadBytes: Data, chainHeadBytes: Data, realmId: String, accountId: String
  ) throws -> ParsedDeviceMeta {
    let expectedChainDigest = ConcordAuthorityCrypto.sha384(chainHeadBytes).base64EncodedString()
    guard let arr = try? JSONSerialization.jsonObject(with: deviceHeadBytes, options: []) as? [Any],
      arr.count == 11,
      let domain = arr[0] as? String, domain == "concord-account-authority",
      let ver = parseExactInt64(arr[1]), ver == 1,
      let tag = arr[2] as? String, tag == "device-head",
      let r = arr[3] as? String, r == realmId,
      let a = arr[4] as? String, a == accountId,
      let lastResB64 = arr[6] as? String,
      let pairChainDigestB64 = arr[8] as? String,
      pairChainDigestB64 == expectedChainDigest
    else {
      throw ConcordCryptoError.invalidInput
    }
    let blobDigest = ConcordAuthorityCrypto.sha384(deviceHeadBytes).base64EncodedString()
    if lastResB64.isEmpty {
      return ParsedDeviceMeta(seq: 0, entryB64: "", blobSha384B64: blobDigest)
    }
    let lastResBytes = try ConcordAuthorityCrypto.decodeCanonicalBase64(lastResB64)
    guard let drArr = try? JSONSerialization.jsonObject(with: lastResBytes, options: []) as? [Any],
      drArr.count == 17,
      let dDomain = drArr[0] as? String, dDomain == "concord-account-authority",
      let dVer = parseExactInt64(drArr[1]), dVer == 1,
      let dTag = drArr[2] as? String, dTag == "device-result",
      let dRealm = drArr[3] as? String, dRealm == realmId,
      let dAcct = drArr[4] as? String, dAcct == accountId,
      let dseq = parseExactInt64(drArr[9]), dseq >= 1
    else {
      throw ConcordCryptoError.invalidInput
    }
    let entryDigest = ConcordAuthorityCrypto.sha384(lastResBytes).base64EncodedString()
    return ParsedDeviceMeta(seq: dseq, entryB64: entryDigest, blobSha384B64: blobDigest)
  }

  private func loadOrCreateMasterKey(createIfMissing: Bool) throws -> SymmetricKey {
    if let existing = try backing.readKey() {
      guard existing.count == 32 else { throw ConcordCryptoError.headTampered }
      return SymmetricKey(data: existing)
    }
    guard createIfMissing else { throw ConcordCryptoError.headTampered }
    var raw = try ConcordCrypto.randomBytes(32)
    defer { raw.resetBytes(in: 0..<raw.count) }
    try backing.writeKey(raw)
    return SymmetricKey(data: raw)
  }

  private func loadHeaderAndVerify(
    realmId: String, accountId: String
  ) throws -> (header: CommitHeader, payload: BlobPayload)? {
    let key = Self.accountKey(realmId: realmId, accountId: accountId)
    guard let headerBytes = try backing.readHeader(account: key) else {
      // No committed Keychain header: treat uncommitted blobs from an interrupted first save as absent.
      return nil
    }
    guard headerBytes.first == Self.formatVersion,
      let header = try? JSONDecoder().decode(CommitHeader.self, from: headerBytes.dropFirst()),
      header.v == 1,
      (header.blob_slot == 0 || header.blob_slot == 1),
      header.realm_id == realmId,
      header.account_id == accountId
    else {
      throw ConcordCryptoError.headTampered
    }
    // Missing or corrupted active slot is tampering (never reset to genesis).
    guard let encrypted = try backing.readBlob(account: key, slot: header.blob_slot),
      encrypted.first == Self.formatVersion,
      encrypted.count >= 1 + 12 + 16
    else {
      throw ConcordCryptoError.headTampered
    }
    let masterKey = try loadOrCreateMasterKey(createIfMissing: false)
    let nonceBytes = encrypted[(encrypted.startIndex + 1)..<(encrypted.startIndex + 13)]
    let ctAndTag = encrypted[(encrypted.startIndex + 13)...]
    let plaintext: Data
    do {
      let nonce = try AES.GCM.Nonce(data: nonceBytes)
      let ct = ctAndTag.dropLast(16)
      let tag = ctAndTag.suffix(16)
      let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ct, tag: tag)
      plaintext = try AES.GCM.open(box, using: masterKey, authenticating: Self.headAad(realmId: realmId, accountId: accountId))
    } catch {
      throw ConcordCryptoError.headTampered
    }
    guard let payload = try? JSONDecoder().decode(BlobPayload.self, from: plaintext) else {
      throw ConcordCryptoError.headTampered
    }
    // Verify digests and internal wire consistency against the Keychain commit header.
    guard let chainBytes = try? ConcordAuthorityCrypto.decodeCanonicalBase64(payload.chain_head_b64),
      let chainMeta = try? Self.parseChainHeadMeta(chainHeadBytes: chainBytes, realmId: realmId, accountId: accountId),
      chainMeta.seq == header.chain_seq,
      chainMeta.entryB64 == header.chain_head_entry_b64,
      chainMeta.blobSha384B64 == header.chain_blob_sha384_b64
    else {
      throw ConcordCryptoError.headTampered
    }
    if header.has_device_head {
      guard !payload.device_head_b64.isEmpty,
        let devBytes = try? ConcordAuthorityCrypto.decodeCanonicalBase64(payload.device_head_b64),
        let devMeta = try? Self.parseDeviceHeadMeta(
          deviceHeadBytes: devBytes, chainHeadBytes: chainBytes, realmId: realmId, accountId: accountId),
        devMeta.seq == header.device_seq,
        devMeta.entryB64 == header.device_head_entry_b64,
        devMeta.blobSha384B64 == header.device_blob_sha384_b64
      else {
        throw ConcordCryptoError.headTampered
      }
    } else if !payload.device_head_b64.isEmpty {
      throw ConcordCryptoError.headTampered
    }
    return (header, payload)
  }

  public func loadHead(realmId: String, accountId: String) throws -> StoredAuthorityHead? {
    guard ConcordAuthorityCrypto.isCanonicalUUID(realmId),
      ConcordAuthorityCrypto.isCanonicalUUID(accountId)
    else {
      throw ConcordCryptoError.invalidInput
    }
    guard let loaded = try loadHeaderAndVerify(realmId: realmId, accountId: accountId) else {
      return nil
    }
    return StoredAuthorityHead(
      chainHeadBase64: loaded.payload.chain_head_b64,
      deviceHeadBase64: loaded.header.has_device_head ? loaded.payload.device_head_b64 : nil,
      everEnrolled: loaded.header.ever_enrolled,
      pinBase64: loaded.header.pin_b64,
      acceptedPinBase64: loaded.header.accepted_pin_b64
    )
  }

  public func saveHead(
    realmId: String,
    accountId: String,
    chainHeadBase64: String,
    deviceHeadBase64: String?,
    everEnrolled: Bool,
    pinBase64: String,
    acceptedPinBase64: String
  ) throws {
    guard ConcordAuthorityCrypto.isCanonicalUUID(realmId),
      ConcordAuthorityCrypto.isCanonicalUUID(accountId)
    else {
      throw ConcordCryptoError.invalidInput
    }
    let pinBytes = try ConcordAuthorityCrypto.decodeCanonicalBase64(pinBase64, allowEmpty: true)
    let acceptedBytes = try ConcordAuthorityCrypto.decodeCanonicalBase64(acceptedPinBase64, allowEmpty: true)
    guard (pinBytes.isEmpty || pinBytes.count == 48),
      (acceptedBytes.isEmpty || acceptedBytes.count == 48)
    else {
      throw ConcordCryptoError.invalidInput
    }
    let chainBytes = try ConcordAuthorityCrypto.decodeCanonicalBase64(chainHeadBase64)
    let chainMeta = try Self.parseChainHeadMeta(chainHeadBytes: chainBytes, realmId: realmId, accountId: accountId)
    let hasDevice = !(deviceHeadBase64 ?? "").isEmpty
    let devMeta: ParsedDeviceMeta?
    if hasDevice, let devB64 = deviceHeadBase64 {
      let devBytes = try ConcordAuthorityCrypto.decodeCanonicalBase64(devB64)
      devMeta = try Self.parseDeviceHeadMeta(
        deviceHeadBytes: devBytes, chainHeadBytes: chainBytes, realmId: realmId, accountId: accountId)
    } else {
      devMeta = nil
    }

    // Load & verify existing state (throws .headTampered if tampered — NEVER overwrites).
    let existingHeader = try loadHeaderAndVerify(realmId: realmId, accountId: accountId)?.header
    if let existing = existingHeader {
      if chainMeta.seq < existing.chain_seq { throw ConcordCryptoError.rollbackRefused }
      if chainMeta.seq == existing.chain_seq && existing.chain_seq > 0 && chainMeta.entryB64 != existing.chain_head_entry_b64 {
        throw ConcordCryptoError.rollbackRefused
      }
      if existing.has_device_head {
        guard hasDevice, let dm = devMeta else { throw ConcordCryptoError.rollbackRefused }
        if dm.seq < existing.device_seq { throw ConcordCryptoError.rollbackRefused }
        if dm.seq == existing.device_seq && existing.device_seq > 0 && dm.entryB64 != existing.device_head_entry_b64 {
          throw ConcordCryptoError.rollbackRefused
        }
      }
      if existing.ever_enrolled && !everEnrolled { throw ConcordCryptoError.rollbackRefused }
      if !existing.pin_b64.isEmpty && pinBase64 != existing.pin_b64 {
        throw ConcordCryptoError.rollbackRefused
      }
    }

    let nextSlot = existingHeader.map { 1 - $0.blob_slot } ?? 0
    let key = Self.accountKey(realmId: realmId, accountId: accountId)
    let masterKey = try loadOrCreateMasterKey(createIfMissing: true)
    let payload = BlobPayload(
      chain_head_b64: chainHeadBase64,
      device_head_b64: hasDevice ? (deviceHeadBase64 ?? "") : ""
    )
    let payloadData = try JSONEncoder().encode(payload)
    let nonceBytes = try ConcordCrypto.randomBytes(12)
    let nonce = try AES.GCM.Nonce(data: nonceBytes)
    let sealed = try AES.GCM.seal(
      payloadData, using: masterKey, nonce: nonce, authenticating: Self.headAad(realmId: realmId, accountId: accountId))
    var encrypted = Data([Self.formatVersion])
    encrypted.append(nonceBytes)
    encrypted.append(sealed.ciphertext)
    encrypted.append(sealed.tag)

    let header = CommitHeader(
      v: 1,
      blob_slot: nextSlot,
      realm_id: realmId,
      account_id: accountId,
      chain_seq: chainMeta.seq,
      chain_head_entry_b64: chainMeta.entryB64,
      chain_blob_sha384_b64: chainMeta.blobSha384B64,
      has_device_head: hasDevice,
      device_seq: devMeta?.seq ?? 0,
      device_head_entry_b64: devMeta?.entryB64 ?? "",
      device_blob_sha384_b64: devMeta?.blobSha384B64 ?? "",
      ever_enrolled: everEnrolled,
      pin_b64: pinBase64,
      accepted_pin_b64: acceptedPinBase64
    )
    var headerData = Data([Self.formatVersion])
    headerData.append(try JSONEncoder().encode(header))

    // Write the inactive slot first so an interrupted write preserves the committed blob.
    try backing.writeBlob(account: key, slot: nextSlot, data: encrypted)
    try backing.writeHeader(account: key, data: headerData)
  }

  public func loadHighWater(realmId: String) throws -> RealmHighWater? {
    guard ConcordAuthorityCrypto.isCanonicalUUID(realmId) else {
      throw ConcordCryptoError.invalidInput
    }
    let key = Self.sha256Hex(realmId)
    guard let raw = try backing.readHighWater(realmKey: key) else { return nil }
    guard raw.first == Self.formatVersion,
      let rec = try? JSONDecoder().decode(HighWaterRecord.self, from: raw.dropFirst()),
      rec.v == 1, rec.realm_id == realmId,
      rec.gen >= 0, rec.serial >= 0, rec.min_valid >= 0
    else {
      throw ConcordCryptoError.headTampered
    }
    return RealmHighWater(gen: rec.gen, serial: rec.serial, minValid: rec.min_valid)
  }

  public func saveHighWater(realmId: String, gen: Int64, serial: Int64, minValid: Int64) throws {
    guard ConcordAuthorityCrypto.isCanonicalUUID(realmId),
      gen >= 0, serial >= 0, minValid >= 0
    else {
      throw ConcordCryptoError.invalidInput
    }
    if let existing = try loadHighWater(realmId: realmId) {
      let cur = (gen, serial, minValid)
      let old = (existing.gen, existing.serial, existing.minValid)
      if cur < old { throw ConcordCryptoError.rollbackRefused }
    }
    let rec = HighWaterRecord(v: 1, realm_id: realmId, gen: gen, serial: serial, min_valid: minValid)
    var out = Data([Self.formatVersion])
    out.append(try JSONEncoder().encode(rec))
    try backing.writeHighWater(realmKey: Self.sha256Hex(realmId), data: out)
  }

  public func clearAll() throws {
    try backing.clearAll()
  }
}
