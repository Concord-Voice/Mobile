import Foundation
import LocalAuthentication
import PhotosUI
import QuickLook
import React
import UIKit
import UniformTypeIdentifiers

/// React Native bridge for ConcordCryptoService. Errors reject with a stable code only, never
/// with key material, plaintext or an underlying system message.
@objc(ConcordCryptoModule)
final class ConcordCryptoModule: NSObject, RCTInvalidating {
  private let service = ConcordCryptoService()
  private let sessions = ConcordSessionKeychain()
  /// What this device knows about servers and accounts (src/e2ee/accountMemory.ts).
  private let accountMemory = ConcordSessionKeychain(service: "com.concordvoice.accounts")
  private let bindingStore = ConcordSessionBindingStore()
  // Argon2id holds 64 MiB for a few hundred milliseconds; keep it off the JS and main threads.
  private let queue = DispatchQueue(label: "com.concordvoice.mobile.crypto")
  // Attachments get their own serial queue: one transfer at a time, never stalls message crypto.
  private let attachmentQueue = DispatchQueue(label: "com.concordvoice.mobile.attachments")
  // Session persistence & ADR-0050 DPoP signing never stall behind biometrics or Argon2id.
  private let sessionQueue = DispatchQueue(label: "com.concordvoice.mobile.session")
  // Account-Key Authority crypto & head persistence serialized independently.
  private let authorityQueue = DispatchQueue(label: "com.concordvoice.mobile.authority")
  private let authorityStore = ConcordAuthorityStore()
  private let securityPrefs = UserDefaults.standard
  private static let appLockKey = "com.concordvoice.security.appLockEnabled"
  private static let inactivityKey = "com.concordvoice.security.inactivityTimeoutSec"
  private static let privacyScreenKey = "com.concordvoice.security.privacyScreenEnabled"
  private static let privacyChangedNotification = Notification.Name(
    "ConcordPrivacyScreenPreferenceChanged")
  // The previewer on screen and its data source, kept alive while it shows; main queue only.
  private weak var shown: QLPreviewController?
  private var preview: AttachmentPreview?
  private weak var pickerController: UIViewController?
  private var pickerDelegate: AttachmentPickerDelegate?

  override init() {
    super.init()
    let attachments = service.attachments
    attachmentQueue.async { attachments.clear() }
  }

  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc func invalidate() {
    service.attachments.cancel()
    DispatchQueue.main.async {
      self.shown?.dismiss(animated: false)
      self.shown = nil
      self.preview = nil
      self.pickerController?.dismiss(animated: false)
      self.pickerController = nil
      self.pickerDelegate?.cancelIfPending()
      self.pickerDelegate = nil
    }
    attachmentQueue.async {
      self.service.attachments.clear()
      Self.clearPickedDirectory()
    }
    queue.async {
      self.authorityQueue.sync { self.service.store.releaseAll() }
    }
  }

  private func run(
    _ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock,
    on queue: DispatchQueue? = nil, _ body: @escaping () throws -> Any
  ) {
    (queue ?? self.queue).async {
      do {
        resolve(try body())
      } catch let error as ConcordCryptoError {
        reject(
          "E_CONCORD_CRYPTO_\(String(describing: error).uppercased())",
          "Crypto operation failed", nil)
      } catch {
        reject("E_CONCORD_CRYPTO", "Crypto operation failed", nil)
      }
    }
  }

  private func baseContextFromDict(_ dict: NSDictionary) throws -> ConcordNonmediaV1.AttachmentV4Base {
    guard let realm = dict["realm"] as? String,
      let scope = dict["scope"] as? String,
      let scopeId = dict["scopeId"] as? String,
      let fileId = dict["fileId"] as? String,
      let uploaderId = dict["uploaderId"] as? String,
      let epochNum = dict["keyEpoch"] as? NSNumber,
      let keyEpoch = ConcordNonmediaV1.exactInt(epochNum)
    else { throw ConcordCryptoError.invalidContext }
    return ConcordNonmediaV1.AttachmentV4Base(
      realm: realm, scope: scope, scopeId: scopeId, fileId: fileId, uploaderId: uploaderId,
      keyEpoch: keyEpoch)
  }

  // MARK: Identity (backward-compatible + preferences bundle)

  @objc func unlockIdentity(
    _ password: NSString, saltBase64: String, wrappedPrivateKeyBase64: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      let clean = try ConcordCrypto.validateUnicodeScalars(password)
      return try self.service.unlockIdentity(
        password: clean, saltBase64: saltBase64,
        wrappedPrivateKeyBase64: wrappedPrivateKeyBase64)
    }
  }

  @objc func unlockIdentityWithPreferences(
    _ password: NSString, saltBase64: String, wrappedPrivateKeyBase64: String,
    keyDerivationAlg: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      let clean = try ConcordCrypto.validateUnicodeScalars(password)
      return try self.service.unlockIdentityWithPreferences(
        password: clean, saltBase64: saltBase64,
        wrappedPrivateKeyBase64: wrappedPrivateKeyBase64,
        keyDerivationAlg: keyDerivationAlg)
    }
  }

  @objc func createIdentity(
    _ password: NSString, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      let clean = try ConcordCrypto.validateUnicodeScalars(password)
      return try self.service.createIdentity(password: clean)
    }
  }

  @objc func publicKeySpki(
    _ privateKeyHandle: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.publicKeySpki(privateKeyHandle: privateKeyHandle)
    }
  }

  // MARK: Channel Keys & Messages / Blobs

  @objc func generateChannelKey(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) { self.service.generateChannelKey() }
  }

  @objc func unwrapChannelKey(
    _ wrappedKeyBase64: String, privateKeyHandle: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.unwrapChannelKey(
        wrappedKeyBase64: wrappedKeyBase64, privateKeyHandle: privateKeyHandle)
    }
  }

  @objc func wrapChannelKey(
    _ channelKeyHandle: String, publicKeySpkiBase64: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.wrapChannelKey(
        channelKeyHandle: channelKeyHandle, publicKeySpkiBase64: publicKeySpkiBase64)
    }
  }

  @objc func encryptMessage(
    _ plaintext: String, channelKeyHandle: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.encryptMessage(plaintext, channelKeyHandle: channelKeyHandle)
    }
  }

  @objc func decryptMessage(
    _ ciphertextBase64: String, channelKeyHandle: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.decryptMessage(ciphertextBase64, channelKeyHandle: channelKeyHandle)
    }
  }

  @objc func encryptBlob(
    _ plaintextJson: String, preferencesKeyHandle: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.encryptBlob(plaintextJson, preferencesKeyHandle: preferencesKeyHandle)
    }
  }

  @objc func decryptBlob(
    _ ciphertextBase64: String, preferencesKeyHandle: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.decryptBlob(ciphertextBase64, preferencesKeyHandle: preferencesKeyHandle)
    }
  }

  @objc func releaseKey(
    _ handle: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      self.service.store.release(handle)
      return NSNull()
    }
  }

  @objc func releaseAll(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      self.authorityQueue.sync { self.service.store.releaseAll() }
      return NSNull()
    }
  }

  // MARK: Biometric Identity Vault

  @objc func persistIdentity(
    _ privateKeyHandle: String, account: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.persistIdentity(privateKeyHandle: privateKeyHandle, account: account)
      return NSNull()
    }
  }

  @objc func persistIdentityWithPreferences(
    _ privateKeyHandle: String, preferencesKeyHandle: NSString?, account: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.persistIdentityWithPreferences(
        privateKeyHandle: privateKeyHandle,
        preferencesKeyHandle: preferencesKeyHandle as String?,
        account: account)
      return NSNull()
    }
  }

  @objc func loadIdentity(
    _ account: String, reason: String, allowUI: Bool,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.loadIdentity(account: account, reason: reason, allowUI: allowUI)
    }
  }

  @objc func loadIdentityWithPreferences(
    _ account: String, reason: String, allowUI: Bool,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.loadIdentityWithPreferences(
        account: account, reason: reason, allowUI: allowUI)
    }
  }

  @objc func deleteIdentity(
    _ account: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.keychain.delete(account: account)
      return NSNull()
    }
  }

  // MARK: Session Vault & ADR-0050 Hardware DPoP Binding (sessionQueue)

  @objc func saveSession(
    _ record: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: sessionQueue) {
      try self.sessions.save(record)
      return NSNull()
    }
  }

  @objc func loadSession(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: sessionQueue) {
      guard let record = try self.sessions.load() else { return NSNull() }
      return record
    }
  }

  @objc func saveAccountMemory(
    _ record: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: sessionQueue) {
      try self.accountMemory.save(record)
      return NSNull()
    }
  }

  @objc func loadAccountMemory(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: sessionQueue) {
      guard let record = try self.accountMemory.load() else { return NSNull() }
      return record
    }
  }

  @objc func deleteSession(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: sessionQueue) {
      try self.sessions.delete()
      return NSNull()
    }
  }

  @objc func createSessionBindingKey(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: sessionQueue) {
      let created = try self.bindingStore.createKey()
      return ["keyId": created.keyId, "jwkThumbprint": created.jwkThumbprint]
    }
  }

  @objc func signSessionRefreshProof(
    _ keyId: String, method: String, url: String, refreshToken: NSString?, iatSeconds: NSNumber?,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: sessionQueue) {
      var iat: Int64?
      if let iatSeconds {
        guard let exact = ConcordNonmediaV1.exactInt(iatSeconds),
          exact >= 0, exact <= ConcordNonmediaV1.maxSafeInt
        else { throw ConcordCryptoError.invalidInput }
        iat = exact
      }
      return try self.bindingStore.signProof(
        keyId: keyId, method: method, url: url, refreshToken: refreshToken as String?,
        iatSeconds: iat)
    }
  }

  @objc func deleteSessionBindingKey(
    _ keyId: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: sessionQueue) {
      try self.bindingStore.deleteKey(keyId: keyId)
      return NSNull()
    }
  }

  @objc func deleteAllSessionBindingKeys(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: sessionQueue) {
      try self.bindingStore.deleteAllKeys()
      return NSNull()
    }
  }

  // MARK: ADR-0051 v1 Dormant Readers & Credential Primitives

  @objc func parseCredentialDescriptor(
    _ authenticatedRealm: String, descriptorUtf8: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.parseCredentialDescriptor(
        authenticatedRealm: authenticatedRealm, descriptorUtf8: descriptorUtf8)
    }
  }

  @objc func channelKeyCapsuleLabel(
    _ fields: NSArray, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.channelKeyCapsuleLabel(fields: fields as? [Any] ?? [])
    }
  }

  @objc func deriveSplitCredential(
    _ password: NSString, descriptorUtf8: String, authenticatedRealm: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      let clean = try ConcordCrypto.validateUnicodeScalars(password)
      return try self.service.deriveSplitCredential(
        password: clean, descriptorUtf8: descriptorUtf8, authenticatedRealm: authenticatedRealm)
    }
  }

  @objc func computeLegacyLoginProof(
    _ password: NSString, mKib: Double, t: Double, p: Double, legacySaltBase64: String,
    realm: String, subjectBase64: String, emailUtf8: String, nonceBase64: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      let clean = try ConcordCrypto.validateUnicodeScalars(password)
      guard let mVal = Int64(exactly: mKib), let tVal = Int64(exactly: t),
        let pVal = Int64(exactly: p)
      else { throw ConcordCryptoError.weakParameters }
      return try self.service.computeLegacyLoginProof(
        password: clean, mKib: mVal, t: tVal, p: pVal, legacySaltBase64: legacySaltBase64,
        realm: realm, subjectBase64: subjectBase64, emailUtf8: emailUtf8, nonceBase64: nonceBase64)
    }
  }

  @objc func openUpgradeChallenge(
    _ challengeCiphertextBase64: String, ticketBase64: String, privateKeyHandle: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.openUpgradeChallenge(
        challengeCiphertextBase64: challengeCiphertextBase64, ticketBase64: ticketBase64,
        privateKeyHandle: privateKeyHandle)
    }
  }

  @objc func computeUpgradeProof(
    _ upgradeSecretHandle: String, ticketBase64: String, submissionFieldsUtf8: NSArray,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      guard let fields = submissionFieldsUtf8 as? [String] else {
        throw ConcordCryptoError.invalidInput
      }
      return try self.service.computeUpgradeProof(
        upgradeSecretHandle: upgradeSecretHandle, ticketBase64: ticketBase64,
        submissionFieldsUtf8: fields)
    }
  }

  @objc func rewrapIdentityWithSplitWrapKey(
    _ privateKeyHandle: String, wrapKeyHandle: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.rewrapIdentityWithSplitWrapKey(
        privateKeyHandle: privateKeyHandle, wrapKeyHandle: wrapKeyHandle)
    }
  }

  @objc func createIdentityKey(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) { try self.service.createIdentityKey() }
  }

  @objc func unwrapIdentityWithSplitWrapKey(
    _ wrappedPrivateKeyBase64: String, wrapKeyHandle: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.unwrapIdentityWithSplitWrapKey(
        wrappedPrivateKeyBase64: wrappedPrivateKeyBase64, wrapKeyHandle: wrapKeyHandle)
    }
  }

  @objc func reencryptBlob(
    _ ciphertextBase64: String, fromKeyHandle: String, toKeyHandle: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.reencryptBlob(
        ciphertextBase64: ciphertextBase64, fromKeyHandle: fromKeyHandle, toKeyHandle: toKeyHandle)
    }
  }

  @objc func randomBytes(
    _ count: Double, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      guard let exact = Int(exactly: count) else { throw ConcordCryptoError.invalidInput }
      return try self.service.randomBytes(count: exact)
    }
  }

  @objc func decryptMessageV1(
    _ envelope: String, channelKeyHandle: String, fields: NSArray,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.decryptMessageV1(
        envelope: envelope, channelKeyHandle: channelKeyHandle, fields: fields as? [Any] ?? [])
    }
  }

  @objc func decryptBlobV1(
    _ envelope: String, preferencesKeyHandle: String, fields: NSArray,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.decryptBlobV1(
        envelope: envelope, preferencesKeyHandle: preferencesKeyHandle,
        fields: fields as? [Any] ?? [])
    }
  }

  @objc func unwrapIdentityV1(
    _ envelope: String, wrapKeyHandle: String, fields: NSArray,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.unwrapIdentityV1(
        envelope: envelope, wrapKeyHandle: wrapKeyHandle, fields: fields as? [Any] ?? [])
    }
  }

  @objc func unwrapRecoveryKeysV1(
    _ privateEnvelope: String, privateFields: NSArray, prefsEnvelope: NSString?,
    prefsFields: NSArray?, privateSaltBase64: String, prefsSaltBase64: NSString?,
    recoveryKeyBase58: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.unwrapRecoveryKeysV1(
        privateEnvelope: privateEnvelope,
        privateFields: privateFields as? [Any] ?? [],
        prefsEnvelope: prefsEnvelope as String?,
        prefsFields: prefsFields as? [Any],
        privateSaltBase64: privateSaltBase64,
        prefsSaltBase64: prefsSaltBase64 as String?,
        recoveryKeyBase58: recoveryKeyBase58)
    }
  }

  // MARK: Recovery Key & TDR v2

  @objc func generateRecoveryKey(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) { try self.service.generateRecoveryKey() }
  }

  @objc func wrapKeysWithRecoveryKey(
    _ privateKeyHandle: String, preferencesKeyHandle: NSString?, recoveryKeyBase58: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.wrapKeysWithRecoveryKey(
        privateKeyHandle: privateKeyHandle,
        preferencesKeyHandle: preferencesKeyHandle as String?,
        recoveryKeyBase58: recoveryKeyBase58)
    }
  }

  @objc func unwrapKeysWithRecoveryKey(
    _ wrappedPrivateKeyBase64: String, privateKeySaltBase64: String,
    wrappedPreferencesKeyBase64: NSString?, preferencesKeySaltBase64: NSString?,
    recoveryKeyBase58: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.unwrapKeysWithRecoveryKey(
        wrappedPrivateKeyBase64: wrappedPrivateKeyBase64,
        privateKeySaltBase64: privateKeySaltBase64,
        wrappedPreferencesKeyBase64: wrappedPreferencesKeyBase64 as String?,
        preferencesKeySaltBase64: preferencesKeySaltBase64 as String?,
        recoveryKeyBase58: recoveryKeyBase58)
    }
  }

  @objc func sha256Base64(
    _ utf8Text: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) { self.service.sha256Base64(utf8Text) }
  }

  @objc func generateDeviceRecoveryKeyPair(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) { try self.service.generateDeviceRecoveryKeyPair() }
  }

  @objc func deriveDeviceRecoverySession(
    _ privateKeyHandle: String, peerPublicKeyBase64: String, canonicalTranscriptUtf8: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.deriveDeviceRecoverySession(
        privateKeyHandle: privateKeyHandle, peerPublicKeyBase64: peerPublicKeyBase64,
        canonicalTranscriptUtf8: canonicalTranscriptUtf8)
    }
  }

  @objc func encryptDeviceRecoveryApproval(
    _ sessionKeyHandle: String, privateKeyHandle: String, transcriptHashBase64: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.encryptDeviceRecoveryApproval(
        sessionKeyHandle: sessionKeyHandle, privateKeyHandle: privateKeyHandle,
        transcriptHashBase64: transcriptHashBase64)
    }
  }

  @objc func decryptDeviceRecoveryApproval(
    _ sessionKeyHandle: String, payloadBase64: String, transcriptHashBase64: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject) {
      try self.service.decryptDeviceRecoveryApproval(
        sessionKeyHandle: sessionKeyHandle, payloadBase64: payloadBase64,
        transcriptHashBase64: transcriptHashBase64)
    }
  }

  // MARK: Attachments (Download, Decrypt, Streaming Upload)

  @objc func downloadAttachment(
    _ url: String, headers: NSDictionary, maxBytes: Double,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: attachmentQueue) {
      guard let headers = headers as? [String: String], let cap = Int64(exactly: maxBytes),
        cap >= 1
      else { throw ConcordCryptoError.invalidInput }
      return try self.service.attachments.download(url: url, headers: headers, maxBytes: cap)
    }
  }

  @objc func decryptAttachment(
    _ id: String, channelKeyHandle: String, fileExtension: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: attachmentQueue) {
      try self.service.decryptAttachment(
        id: id, channelKeyHandle: channelKeyHandle, fileExtension: fileExtension)
    }
  }

  @objc func decryptAttachmentV4(
    _ id: String, channelKeyHandle: String, fileExtension: String, context: NSDictionary,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: attachmentQueue) {
      let base = try self.baseContextFromDict(context)
      return try self.service.decryptAttachmentV4(
        id: id, channelKeyHandle: channelKeyHandle, fileExtension: fileExtension, baseContext: base)
    }
  }

  @objc func prepareAttachmentUpload(
    _ sourceUri: String, envelopeVersion: Double, maxPlaintextBytes: Double,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: attachmentQueue) {
      guard let cap = Int64(exactly: maxPlaintextBytes), cap >= 1 else {
        throw ConcordCryptoError.invalidInput
      }
      guard let version = Int64(exactly: envelopeVersion),
        let vByte = UInt8(exactly: version)
      else { throw ConcordCryptoError.unsupportedFormat }
      return try self.service.attachments.prepareUpload(
        sourceUri: sourceUri, envelopeVersion: vByte, maxPlaintextBytes: cap)
    }
  }

  @objc func encryptAttachmentChunk(
    _ uploadId: String, chunkIndex: Double, channelKeyHandle: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: attachmentQueue) {
      guard let idx64 = Int64(exactly: chunkIndex), let idx = UInt32(exactly: idx64) else {
        throw ConcordCryptoError.invalidInput
      }
      return try self.service.encryptAttachmentChunk(
        uploadId: uploadId, chunkIndex: idx, channelKeyHandle: channelKeyHandle)
    }
  }

  @objc func uploadAttachmentChunk(
    _ uploadId: String, partId: String, url: String, headers: NSDictionary,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: attachmentQueue) {
      guard let headers = headers as? [String: String] else {
        throw ConcordCryptoError.invalidInput
      }
      return try self.service.attachments.uploadChunk(
        uploadId: uploadId, partId: partId, url: url, headers: headers)
    }
  }

  @objc func resetAttachmentUpload(
    _ uploadId: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: attachmentQueue) {
      try self.service.attachments.resetUpload(uploadId: uploadId)
      return NSNull()
    }
  }

  @objc func disposeAttachmentUpload(
    _ uploadId: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    service.attachments.cancel()
    run(resolve, reject, on: attachmentQueue) {
      self.service.attachments.disposeUpload(uploadId: uploadId)
      return NSNull()
    }
  }

  @objc func readAttachmentText(
    _ uri: String, maxBytes: Double,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: attachmentQueue) {
      guard let cap = Int64(exactly: maxBytes), cap >= 0 else {
        throw ConcordCryptoError.invalidInput
      }
      return try self.service.attachments.readText(uri: uri, maxBytes: cap)
    }
  }

  @objc func clearAttachments(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    service.attachments.cancel()
    DispatchQueue.main.async {
      self.shown?.dismiss(animated: false)
      self.shown = nil
      self.preview = nil
    }
    run(resolve, reject, on: attachmentQueue) {
      self.service.attachments.clear()
      Self.clearPickedDirectory()
      return NSNull()
    }
  }

  @objc func attachmentImageSize(
    _ uri: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: attachmentQueue) { try self.service.attachments.imageSize(uri: uri) }
  }

  @objc func previewAttachment(
    _ uri: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let file = try? service.attachments.plaintext(uri) else {
      return reject("E_CONCORD_CRYPTO_INVALIDINPUT", "Crypto operation failed", nil)
    }
    DispatchQueue.main.async {
      guard QLPreviewController.canPreview(file as NSURL) else { return resolve(false) }
      guard self.shown == nil, let host = RCTPresentedViewController(),
        host.viewIfLoaded?.window != nil, !host.isBeingDismissed, host.presentedViewController == nil
      else { return resolve(true) }
      let preview = AttachmentPreview(file) { [weak self] in self?.preview = nil }
      self.preview = preview
      let controller = QLPreviewController()
      controller.dataSource = preview
      controller.delegate = preview
      self.shown = controller
      host.present(controller, animated: true)
      resolve(true)
    }
  }

  @objc func deleteAttachment(
    _ uri: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: attachmentQueue) {
      try self.service.attachments.delete(uri: uri)
      return NSNull()
    }
  }

  /// UUID() draws from the system CSPRNG.
  @objc func randomId(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(UUID().uuidString.lowercased())
  }

  // MARK: - Account-Key Authority v1 (ADR-0045)

  @objc func sha384Base64(
    _ dataBase64: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) { try self.service.sha384Base64(dataBase64) }
  }

  @objc func sha512Base64(
    _ dataBase64: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) { try self.service.sha512Base64(dataBase64) }
  }

  @objc func validateRsa4096EkSpki(
    _ spkiBase64: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) { try self.service.validateRsa4096EkSpki(spkiBase64) }
  }

  @objc func p384TlsPin(
    _ pointBase64: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) { try self.service.p384TlsPin(pointBase64) }
  }

  @objc func verifyP384Signature(
    _ pointBase64: String, messageBase64: String, signatureBase64: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) {
      try self.service.verifyP384Signature(
        pointBase64: pointBase64, messageBase64: messageBase64, signatureBase64: signatureBase64)
    }
  }

  @objc func signRsaPssSha256(
    _ privateKeyHandle: String, messageBase64: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) {
      try self.service.signRsaPssSha256(
        privateKeyHandle: privateKeyHandle, messageBase64: messageBase64)
    }
  }

  @objc func verifyRsaPssSha256(
    _ spkiBase64: String, messageBase64: String, signatureBase64: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) {
      try self.service.verifyRsaPssSha256(
        spkiBase64: spkiBase64, messageBase64: messageBase64, signatureBase64: signatureBase64)
    }
  }

  @objc func generateAuthorityDkxKeyPair(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) { self.service.generateAuthorityDkxKeyPair() }
  }

  @objc func openDeviceWrap(
    _ dkxPrivateKeyHandle: String,
    realmId: String,
    accountId: String,
    recipientDeviceId: String,
    deviceEntryDigestBase64: String,
    epkBase64: String,
    nonceBase64: String,
    ciphertextBase64: String,
    expectRoot: Bool,
    expectedRootPointBase64: String?,
    expectedEkSpkiBase64: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) {
      try self.service.openDeviceWrap(
        dkxPrivateKeyHandle: dkxPrivateKeyHandle,
        realmId: realmId,
        accountId: accountId,
        recipientDeviceId: recipientDeviceId,
        deviceEntryDigestBase64: deviceEntryDigestBase64,
        epkBase64: epkBase64,
        nonceBase64: nonceBase64,
        ciphertextBase64: ciphertextBase64,
        expectRoot: expectRoot,
        expectedRootPointBase64: expectedRootPointBase64,
        expectedEkSpkiBase64: expectedEkSpkiBase64
      )
    }
  }

  @objc func sealDeviceWrap(
    _ realmId: String,
    accountId: String,
    recipientDeviceId: String,
    recipientDkxBase64: String,
    deviceEntryDigestBase64: String,
    ekPrivateKeyHandle: String,
    rootPrivateKeyHandle: String?,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) {
      try self.service.sealDeviceWrap(
        realmId: realmId,
        accountId: accountId,
        recipientDeviceId: recipientDeviceId,
        recipientDkxBase64: recipientDkxBase64,
        deviceEntryDigestBase64: deviceEntryDigestBase64,
        ekPrivateKeyHandle: ekPrivateKeyHandle,
        rootPrivateKeyHandle: rootPrivateKeyHandle
      )
    }
  }

  @objc func loadAuthorityHead(
    _ realmId: String, accountId: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) {
      guard let head = try self.authorityStore.loadHead(realmId: realmId, accountId: accountId) else {
        return NSNull()
      }
      return [
        "chainHeadBase64": head.chainHeadBase64,
        "deviceHeadBase64": head.deviceHeadBase64.map { $0 as Any } ?? NSNull(),
        "everEnrolled": head.everEnrolled,
        "pinBase64": head.pinBase64,
        "acceptedPinBase64": head.acceptedPinBase64,
      ] as [String: Any]
    }
  }

  @objc func saveAuthorityHead(
    _ realmId: String,
    accountId: String,
    chainHeadBase64: String,
    deviceHeadBase64: String?,
    everEnrolled: Bool,
    pinBase64: String,
    acceptedPinBase64: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) {
      try self.authorityStore.saveHead(
        realmId: realmId,
        accountId: accountId,
        chainHeadBase64: chainHeadBase64,
        deviceHeadBase64: deviceHeadBase64,
        everEnrolled: everEnrolled,
        pinBase64: pinBase64,
        acceptedPinBase64: acceptedPinBase64
      )
      return NSNull()
    }
  }

  @objc func loadRealmHighWater(
    _ realmId: String,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) {
      guard let hw = try self.authorityStore.loadHighWater(realmId: realmId) else {
        return NSNull()
      }
      return [
        "gen": NSNumber(value: hw.gen),
        "serial": NSNumber(value: hw.serial),
        "minValid": NSNumber(value: hw.minValid),
      ] as [String: Any]
    }
  }

  @objc func saveRealmHighWater(
    _ realmId: String, gen: Double, serial: Double, minValid: Double,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) {
      guard let g = Int64(exactly: gen), let s = Int64(exactly: serial), let m = Int64(exactly: minValid),
        g >= 0, s >= 0, m >= 0
      else {
        throw ConcordCryptoError.invalidInput
      }
      try self.authorityStore.saveHighWater(realmId: realmId, gen: g, serial: s, minValid: m)
      return NSNull()
    }
  }

  @objc func clearAllAuthorityState(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    run(resolve, reject, on: authorityQueue) {
      try self.authorityStore.clearAll()
      return NSNull()
    }
  }

  // MARK: - Native App-Lock & Privacy Screen Prefs

  @objc func getSecurityPrefs(
    _ resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    let appLockEnabled = securityPrefs.bool(forKey: Self.appLockKey)
    let timeout =
      securityPrefs.object(forKey: Self.inactivityKey) == nil
      ? 300
      : securityPrefs.integer(forKey: Self.inactivityKey)
    let privacyEnabled =
      securityPrefs.object(forKey: Self.privacyScreenKey) == nil
      ? true
      : securityPrefs.bool(forKey: Self.privacyScreenKey)
    resolve([
      "appLockEnabled": appLockEnabled,
      "inactivityTimeoutSec": timeout,
      "privacyScreenEnabled": privacyEnabled,
    ] as [String: Any])
  }

  @objc func setSecurityPrefs(
    _ appLockEnabled: Bool, inactivityTimeoutSec: Double, privacyScreenEnabled: Bool,
    resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let timeout = Int(exactly: inactivityTimeoutSec), timeout >= 0, timeout <= 86_400 else {
      reject("E_CONCORD_CRYPTO_INVALIDINPUT", "Crypto operation failed", nil)
      return
    }
    securityPrefs.set(appLockEnabled, forKey: Self.appLockKey)
    securityPrefs.set(timeout, forKey: Self.inactivityKey)
    securityPrefs.set(privacyScreenEnabled, forKey: Self.privacyScreenKey)
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: Self.privacyChangedNotification, object: nil)
    }
    resolve(NSNull())
  }

  @objc func copyToClipboard(
    _ text: String, sensitive: Bool, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.main.async {
      var options: [UIPasteboard.OptionsKey: Any] = [:]
      if sensitive {
        options[.localOnly] = true
        options[.expirationDate] = Date().addingTimeInterval(60)
      }
      UIPasteboard.general.setItems([[UTType.plainText.identifier: text]], options: options)
      resolve(NSNull())
    }
  }

  @objc func pickAttachment(
    _ mode: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.main.async {
      guard self.shown == nil, self.pickerController == nil, self.pickerDelegate == nil,
        let host = RCTPresentedViewController(),
        host.viewIfLoaded?.window != nil, !host.isBeingDismissed, host.presentedViewController == nil
      else {
        resolve(NSNull())
        return
      }
      weak var weakDelegate: AttachmentPickerDelegate?
      let delegate = AttachmentPickerDelegate(
        queue: self.attachmentQueue,
        resolve: resolve,
        reject: reject
      ) { [weak self] in
        self?.pickerController = nil
        if let d = weakDelegate, self?.pickerDelegate === d {
          self?.pickerDelegate = nil
        }
      }
      weakDelegate = delegate
      self.pickerDelegate = delegate
      if mode == "media" {
        var config = PHPickerConfiguration()
        config.selectionLimit = 1
        config.filter = .any(of: [.images, .videos])
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = delegate
        picker.presentationController?.delegate = delegate
        self.pickerController = picker
        host.present(picker, animated: true)
      } else {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
        picker.allowsMultipleSelection = false
        picker.delegate = delegate
        picker.presentationController?.delegate = delegate
        self.pickerController = picker
        host.present(picker, animated: true)
      }
    }
  }

  fileprivate static func pickedDirectory() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("concord-picked", isDirectory: true)
  }

  fileprivate static func clearPickedDirectory() {
    let dir = pickedDirectory()
    try? FileManager.default.removeItem(at: dir)
  }

  @objc func authenticateAppLock(
    _ reason: String, resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    let context = LAContext()
    var canEvalError: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &canEvalError) else {
      reject("E_CONCORD_CRYPTO_NOBIOMETRICS", "Crypto operation failed", nil)
      return
    }
    context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, error in
      if ok {
        resolve(NSNull())
        return
      }
      if let laErr = error as? LAError {
        switch laErr.code {
        case .userCancel, .appCancel, .systemCancel:
          reject("E_CONCORD_CRYPTO_USERCANCELLED", "Crypto operation failed", nil)
          return
        case .passcodeNotSet, .biometryNotEnrolled, .biometryNotAvailable:
          reject("E_CONCORD_CRYPTO_NOBIOMETRICS", "Crypto operation failed", nil)
          return
        default:
          break
        }
      }
      reject("E_CONCORD_CRYPTO_AUTHENTICATIONFAILED", "Crypto operation failed", nil)
    }
  }

  /// Each sample blocks on a download, so a long member list must not take a thread per avatar.
  private static let imageSampleQueue: OperationQueue = {
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 4
    queue.qualityOfService = .utility
    return queue
  }()

  @objc(sampleImagePixels:headers:resolve:reject:)
  func sampleImagePixels(
    _ uri: String,
    headers: NSDictionary,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    var stringHeaders: [String: String] = [:]
    for (k, v) in headers {
      if let ks = k as? String, let vs = v as? String {
        stringHeaders[ks] = vs
      }
    }
    Self.imageSampleQueue.addOperation {
      guard let sample = ConcordImagePixelSampler.sample(uri: uri, headers: stringHeaders) else {
        resolve(NSNull())
        return
      }
      resolve(sample.base64EncodedString())
    }
  }

  @objc(fetchLinkPreviewHop:headers:maxBytes:resolve:reject:)
  func fetchLinkPreviewHop(
    _ url: String,
    headers: NSDictionary,
    maxBytes: Double,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    var stringHeaders: [String: String] = [:]
    for (k, v) in headers {
      if let ks = k as? String, let vs = v as? String {
        stringHeaders[ks] = vs
      }
    }
    let limit = maxBytes.isFinite && maxBytes > 0 ? Int(min(maxBytes, 12.0 * 1024.0 * 1024.0)) : 256 * 1024
    DispatchQueue.global(qos: .utility).async {
      do {
        let result = try ConcordHttpFetcher.fetchLinkPreviewHop(
          rawUrl: url,
          headers: stringHeaders,
          maxBytes: limit
        )
        resolve(result.toDictionary())
      } catch ConcordLinkPreviewError.invalidUrl {
        reject("E_CONCORD_PREVIEW_INVALID_URL", "Invalid URL", nil)
      } catch ConcordLinkPreviewError.unsupportedScheme {
        reject("E_CONCORD_PREVIEW_UNSUPPORTED_SCHEME", "Unsupported scheme", nil)
      } catch ConcordLinkPreviewError.blockedAddress {
        reject("E_CONCORD_PREVIEW_BLOCKED_ADDRESS", "Blocked address", nil)
      } catch ConcordLinkPreviewError.timeout {
        reject("E_CONCORD_PREVIEW_TIMEOUT", "Request timed out", nil)
      } catch {
        reject("E_CONCORD_PREVIEW_NETWORK_ERROR", "Network error", nil)
      }
    }
  }
}

/// The previewer's one item. It drops itself once the previewer closes.
private final class AttachmentPreview: NSObject, QLPreviewControllerDataSource,
  QLPreviewControllerDelegate
{
  private let file: URL
  private let closed: () -> Void

  init(_ file: URL, closed: @escaping () -> Void) {
    self.file = file
    self.closed = closed
  }

  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int)
    -> QLPreviewItem
  { file as NSURL }

  func previewControllerDidDismiss(_ controller: QLPreviewController) { closed() }
}

/// Stages a single user-picked image, video, or document into `tmp/concord-picked`
/// with complete file protection so `prepareUpload` can stream-encrypt it.
private final class AttachmentPickerDelegate: NSObject, PHPickerViewControllerDelegate,
  UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate
{
  private let queue: DispatchQueue
  private let resolve: RCTPromiseResolveBlock
  private let reject: RCTPromiseRejectBlock
  private let finished: () -> Void
  private let lock = NSLock()
  private var cancelled = false
  private var settled = false

  init(
    queue: DispatchQueue,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock,
    finished: @escaping () -> Void
  ) {
    self.queue = queue
    self.resolve = resolve
    self.reject = reject
    self.finished = finished
  }

  private func isCancelled() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return cancelled
  }

  func cancelIfPending() {
    lock.lock()
    cancelled = true
    lock.unlock()
    finishWithNil()
  }

  private func finishWithNil() {
    DispatchQueue.main.async {
      guard !self.settled else { return }
      self.settled = true
      self.finished()
      self.resolve(NSNull())
    }
  }

  private func finishWithResult(_ payload: [String: Any]) {
    DispatchQueue.main.async {
      guard !self.settled else { return }
      self.settled = true
      self.finished()
      self.resolve(payload)
    }
  }

  private func finishWithError(_ code: String) {
    DispatchQueue.main.async {
      guard !self.settled else { return }
      self.settled = true
      self.finished()
      self.reject(code, "Attachment picker failed", nil)
    }
  }

  private static func sanitizedExtension(from url: URL) -> String {
    let ext = url.pathExtension.lowercased().filter { $0.isLetter || $0.isNumber }
    return ext.isEmpty || ext.count > 12 ? "bin" : ext
  }

  private static func mimeType(for url: URL, fallbackType: UTType?) -> String {
    if let type = UTType(filenameExtension: url.pathExtension), let mime = type.preferredMIMEType {
      return mime
    }
    if let mime = fallbackType?.preferredMIMEType {
      return mime
    }
    return "application/octet-stream"
  }

  private func stageFile(from sourceURL: URL, suggestedName: String?, fallbackType: UTType?) {
    if isCancelled() {
      finishWithNil()
      return
    }
    let dir = ConcordCryptoModule.pickedDirectory()
    var destURL: URL?
    do {
      try FileManager.default.createDirectory(
        at: dir,
        withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.complete])
      let ext = Self.sanitizedExtension(from: sourceURL)
      let targetURL = dir.appendingPathComponent("\(UUID().uuidString).\(ext)")
      let accessed = sourceURL.startAccessingSecurityScopedResource()
      defer { if accessed { sourceURL.stopAccessingSecurityScopedResource() } }
      let vals = try sourceURL.resourceValues(forKeys: [.isRegularFileKey])
      guard vals.isRegularFile == true else {
        throw ConcordCryptoError.invalidInput
      }
      try FileManager.default.copyItem(at: sourceURL, to: targetURL)
      destURL = targetURL
      try FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.complete], ofItemAtPath: targetURL.path)
      if isCancelled() {
        try? FileManager.default.removeItem(at: targetURL)
        finishWithNil()
        return
      }
      let attrs = try FileManager.default.attributesOfItem(atPath: targetURL.path)
      let size = (attrs[.size] as? NSNumber)?.doubleValue ?? 0
      let name = (suggestedName?.isEmpty == false ? suggestedName! : sourceURL.lastPathComponent)
      let mime = Self.mimeType(for: sourceURL, fallbackType: fallbackType)
      finishWithResult([
        "uri": targetURL.absoluteString,
        "name": name.isEmpty ? "attachment.\(ext)" : name,
        "mimeType": mime,
        "size": size,
      ])
    } catch {
      if let targetURL = destURL {
        try? FileManager.default.removeItem(at: targetURL)
      }
      finishWithError("E_CONCORD_CRYPTO_INVALIDINPUT")
    }
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    finishWithNil()
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    finishWithNil()
  }

  func documentPicker(
    _ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]
  ) {
    guard let first = urls.first else {
      finishWithNil()
      return
    }
    queue.async {
      self.stageFile(from: first, suggestedName: first.lastPathComponent, fallbackType: nil)
    }
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard let item = results.first else {
      finishWithNil()
      return
    }
    let provider = item.itemProvider
    let typeId =
      provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .movie) == true })
      ?? provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .image) == true })
      ?? provider.registeredTypeIdentifiers.first
    guard let chosenType = typeId else {
      finishWithNil()
      return
    }
    let utType = UTType(chosenType)
    provider.loadFileRepresentation(forTypeIdentifier: chosenType) { [weak self] url, error in
      guard let self = self else { return }
      guard error == nil, let url = url else {
        self.finishWithError("E_CONCORD_CRYPTO_INVALIDINPUT")
        return
      }
      // Copy immediately before loadFileRepresentation deletes its temporary URL.
      self.stageFile(from: url, suggestedName: provider.suggestedName, fallbackType: utType)
    }
  }
}
