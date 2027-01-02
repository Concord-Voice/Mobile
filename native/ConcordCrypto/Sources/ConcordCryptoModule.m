#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(ConcordCryptoModule, NSObject)

RCT_EXTERN_METHOD(unlockIdentity:(NSString *)password
                  saltBase64:(NSString *)saltBase64
                  wrappedPrivateKeyBase64:(NSString *)wrappedPrivateKeyBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(unlockIdentityWithPreferences:(NSString *)password
                  saltBase64:(NSString *)saltBase64
                  wrappedPrivateKeyBase64:(NSString *)wrappedPrivateKeyBase64
                  keyDerivationAlg:(NSString *)keyDerivationAlg
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(createIdentity:(NSString *)password
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(publicKeySpki:(NSString *)privateKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(generateChannelKey:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(unwrapChannelKey:(NSString *)wrappedKeyBase64
                  privateKeyHandle:(NSString *)privateKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(wrapChannelKey:(NSString *)channelKeyHandle
                  publicKeySpkiBase64:(NSString *)publicKeySpkiBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(encryptMessage:(NSString *)plaintext
                  channelKeyHandle:(NSString *)channelKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(decryptMessage:(NSString *)ciphertextBase64
                  channelKeyHandle:(NSString *)channelKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(encryptBlob:(NSString *)plaintextJson
                  preferencesKeyHandle:(NSString *)preferencesKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(decryptBlob:(NSString *)ciphertextBase64
                  preferencesKeyHandle:(NSString *)preferencesKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(releaseKey:(NSString *)handle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(releaseAll:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(persistIdentity:(NSString *)privateKeyHandle
                  account:(NSString *)account
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(persistIdentityWithPreferences:(NSString *)privateKeyHandle
                  preferencesKeyHandle:(NSString * _Nullable)preferencesKeyHandle
                  account:(NSString *)account
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(loadIdentity:(NSString *)account
                  reason:(NSString *)reason
                  allowUI:(BOOL)allowUI
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(loadIdentityWithPreferences:(NSString *)account
                  reason:(NSString *)reason
                  allowUI:(BOOL)allowUI
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(deleteIdentity:(NSString *)account
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(saveSession:(NSString *)record
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(loadSession:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(saveAccountMemory:(NSString *)record
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(loadAccountMemory:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(deleteSession:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(createSessionBindingKey:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(signSessionRefreshProof:(NSString *)keyId
                  method:(NSString *)method
                  url:(NSString *)url
                  refreshToken:(NSString * _Nullable)refreshToken
                  iatSeconds:(NSNumber * _Nullable)iatSeconds
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(deleteSessionBindingKey:(NSString *)keyId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(deleteAllSessionBindingKeys:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(parseCredentialDescriptor:(NSString *)authenticatedRealm
                  descriptorUtf8:(NSString *)descriptorUtf8
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(channelKeyCapsuleLabel:(NSArray *)fields
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(deriveSplitCredential:(NSString *)password
                  descriptorUtf8:(NSString *)descriptorUtf8
                  authenticatedRealm:(NSString *)authenticatedRealm
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(computeLegacyLoginProof:(NSString *)password
                  mKib:(double)mKib
                  t:(double)t
                  p:(double)p
                  legacySaltBase64:(NSString *)legacySaltBase64
                  realm:(NSString *)realm
                  subjectBase64:(NSString *)subjectBase64
                  emailUtf8:(NSString *)emailUtf8
                  nonceBase64:(NSString *)nonceBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(openUpgradeChallenge:(NSString *)challengeCiphertextBase64
                  ticketBase64:(NSString *)ticketBase64
                  privateKeyHandle:(NSString *)privateKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(computeUpgradeProof:(NSString *)upgradeSecretHandle
                  ticketBase64:(NSString *)ticketBase64
                  submissionFieldsUtf8:(NSArray *)submissionFieldsUtf8
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(rewrapIdentityWithSplitWrapKey:(NSString *)privateKeyHandle
                  wrapKeyHandle:(NSString *)wrapKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(createIdentityKey:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(unwrapIdentityWithSplitWrapKey:(NSString *)wrappedPrivateKeyBase64
                  wrapKeyHandle:(NSString *)wrapKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(reencryptBlob:(NSString *)ciphertextBase64
                  fromKeyHandle:(NSString *)fromKeyHandle
                  toKeyHandle:(NSString *)toKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(randomBytes:(double)count
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(decryptMessageV1:(NSString *)envelope
                  channelKeyHandle:(NSString *)channelKeyHandle
                  fields:(NSArray *)fields
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(decryptBlobV1:(NSString *)envelope
                  preferencesKeyHandle:(NSString *)preferencesKeyHandle
                  fields:(NSArray *)fields
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(unwrapIdentityV1:(NSString *)envelope
                  wrapKeyHandle:(NSString *)wrapKeyHandle
                  fields:(NSArray *)fields
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(unwrapRecoveryKeysV1:(NSString *)privateEnvelope
                  privateFields:(NSArray *)privateFields
                  prefsEnvelope:(NSString * _Nullable)prefsEnvelope
                  prefsFields:(NSArray * _Nullable)prefsFields
                  privateSaltBase64:(NSString *)privateSaltBase64
                  prefsSaltBase64:(NSString * _Nullable)prefsSaltBase64
                  recoveryKeyBase58:(NSString *)recoveryKeyBase58
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(generateRecoveryKey:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(wrapKeysWithRecoveryKey:(NSString *)privateKeyHandle
                  preferencesKeyHandle:(NSString * _Nullable)preferencesKeyHandle
                  recoveryKeyBase58:(NSString *)recoveryKeyBase58
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(unwrapKeysWithRecoveryKey:(NSString *)wrappedPrivateKeyBase64
                  privateKeySaltBase64:(NSString *)privateKeySaltBase64
                  wrappedPreferencesKeyBase64:(NSString * _Nullable)wrappedPreferencesKeyBase64
                  preferencesKeySaltBase64:(NSString * _Nullable)preferencesKeySaltBase64
                  recoveryKeyBase58:(NSString *)recoveryKeyBase58
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sha256Base64:(NSString *)utf8Text
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(generateDeviceRecoveryKeyPair:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(deriveDeviceRecoverySession:(NSString *)privateKeyHandle
                  peerPublicKeyBase64:(NSString *)peerPublicKeyBase64
                  canonicalTranscriptUtf8:(NSString *)canonicalTranscriptUtf8
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(encryptDeviceRecoveryApproval:(NSString *)sessionKeyHandle
                  privateKeyHandle:(NSString *)privateKeyHandle
                  transcriptHashBase64:(NSString *)transcriptHashBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(decryptDeviceRecoveryApproval:(NSString *)sessionKeyHandle
                  payloadBase64:(NSString *)payloadBase64
                  transcriptHashBase64:(NSString *)transcriptHashBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(randomId:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(downloadAttachment:(NSString *)url
                  headers:(NSDictionary *)headers
                  maxBytes:(double)maxBytes
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(decryptAttachment:(NSString *)fileId
                  channelKeyHandle:(NSString *)channelKeyHandle
                  fileExtension:(NSString *)fileExtension
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(decryptAttachmentV4:(NSString *)fileId
                  channelKeyHandle:(NSString *)channelKeyHandle
                  fileExtension:(NSString *)fileExtension
                  context:(NSDictionary *)context
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(prepareAttachmentUpload:(NSString *)sourceUri
                  envelopeVersion:(double)envelopeVersion
                  maxPlaintextBytes:(double)maxPlaintextBytes
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(encryptAttachmentChunk:(NSString *)uploadId
                  chunkIndex:(double)chunkIndex
                  channelKeyHandle:(NSString *)channelKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(uploadAttachmentChunk:(NSString *)uploadId
                  partId:(NSString *)partId
                  url:(NSString *)url
                  headers:(NSDictionary *)headers
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(resetAttachmentUpload:(NSString *)uploadId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(disposeAttachmentUpload:(NSString *)uploadId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(readAttachmentText:(NSString *)uri
                  maxBytes:(double)maxBytes
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(clearAttachments:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(attachmentImageSize:(NSString *)uri
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(previewAttachment:(NSString *)uri
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(deleteAttachment:(NSString *)uri
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sha384Base64:(NSString *)dataBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sha512Base64:(NSString *)dataBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(validateRsa4096EkSpki:(NSString *)spkiBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(p384TlsPin:(NSString *)pointBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(verifyP384Signature:(NSString *)pointBase64
                  messageBase64:(NSString *)messageBase64
                  signatureBase64:(NSString *)signatureBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(signRsaPssSha256:(NSString *)privateKeyHandle
                  messageBase64:(NSString *)messageBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(verifyRsaPssSha256:(NSString *)spkiBase64
                  messageBase64:(NSString *)messageBase64
                  signatureBase64:(NSString *)signatureBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(generateAuthorityDkxKeyPair:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(openDeviceWrap:(NSString *)dkxPrivateKeyHandle
                  realmId:(NSString *)realmId
                  accountId:(NSString *)accountId
                  recipientDeviceId:(NSString *)recipientDeviceId
                  deviceEntryDigestBase64:(NSString *)deviceEntryDigestBase64
                  epkBase64:(NSString *)epkBase64
                  nonceBase64:(NSString *)nonceBase64
                  ciphertextBase64:(NSString *)ciphertextBase64
                  expectRoot:(BOOL)expectRoot
                  expectedRootPointBase64:(NSString * _Nullable)expectedRootPointBase64
                  expectedEkSpkiBase64:(NSString *)expectedEkSpkiBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sealDeviceWrap:(NSString *)realmId
                  accountId:(NSString *)accountId
                  recipientDeviceId:(NSString *)recipientDeviceId
                  recipientDkxBase64:(NSString *)recipientDkxBase64
                  deviceEntryDigestBase64:(NSString *)deviceEntryDigestBase64
                  ekPrivateKeyHandle:(NSString *)ekPrivateKeyHandle
                  rootPrivateKeyHandle:(NSString * _Nullable)rootPrivateKeyHandle
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(loadAuthorityHead:(NSString *)realmId
                  accountId:(NSString *)accountId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(saveAuthorityHead:(NSString *)realmId
                  accountId:(NSString *)accountId
                  chainHeadBase64:(NSString *)chainHeadBase64
                  deviceHeadBase64:(NSString * _Nullable)deviceHeadBase64
                  everEnrolled:(BOOL)everEnrolled
                  pinBase64:(NSString *)pinBase64
                  acceptedPinBase64:(NSString *)acceptedPinBase64
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(loadRealmHighWater:(NSString *)realmId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(saveRealmHighWater:(NSString *)realmId
                  gen:(double)gen
                  serial:(double)serial
                  minValid:(double)minValid
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(clearAllAuthorityState:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(getSecurityPrefs:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(setSecurityPrefs:(BOOL)appLockEnabled
                  inactivityTimeoutSec:(double)inactivityTimeoutSec
                  privacyScreenEnabled:(BOOL)privacyScreenEnabled
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(authenticateAppLock:(NSString *)reason
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(copyToClipboard:(NSString *)text
                  sensitive:(BOOL)sensitive
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(pickAttachment:(NSString *)mode
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sampleImagePixels:(NSString *)uri
                  headers:(NSDictionary *)headers
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(fetchLinkPreviewHop:(NSString *)url
                  headers:(NSDictionary *)headers
                  maxBytes:(double)maxBytes
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
