import { NativeModules } from 'react-native';
import { base64ToBytes } from './utils/base64url';

/**
 * Opaque native key handle. Key bytes never cross into JavaScript, and the identity key
 * never leaves native code. JS can still ask native code to wrap a channel key to any
 * 4096-bit public key it passes, so the JS bundle is part of the trust boundary.
 */
export type KeyHandle = string & { readonly __brand: 'ConcordKeyHandle' };

/**
 * What proves a sign-in in place of the password. The server keeps the field name `password`
 * for it in some requests, so only this type tells the two apart.
 */
export type AuthText = string & { readonly __brand: 'ConcordAuthText' };

export type KeyDerivationAlg = 'argon2id' | 'pbkdf2';

export type CreatedIdentity = {
  privateKeyHandle: KeyHandle;
  publicKeySpkiBase64: string;
  wrappedPrivateKeyBase64: string;
  keyDerivationSalt: string;
  keyDerivationAlg: 'argon2id';
};

export type UnlockedIdentity = {
  privateKeyHandle: KeyHandle;
  preferencesKeyHandle: KeyHandle;
  publicKeySpkiBase64: string;
};

export type LoadedIdentityBundle = {
  privateKeyHandle: KeyHandle;
  preferencesKeyHandle: KeyHandle | null;
  publicKeySpkiBase64: string;
};

export type NonmediaScope = 'channel' | 'dm';
export type NonmediaBlobPurpose =
  'preferences' | 'saved_gifs' | 'friend_organization' | 'presence_overrides';

export type MessageV1Context = {
  realm: string;
  scope: NonmediaScope;
  scopeId: string;
  messageId: string;
  senderId: string;
  keyEpoch: number;
  contentKind: 'message-body';
};

export type BlobV1Context = {
  realm: string;
  accountId: string;
  blobPurpose: NonmediaBlobPurpose;
  schemaVersion: 1;
};

export type AccountEkWrapV1Context = {
  realm: string;
  accountId: string;
  keyPurpose: 'account-rsa-oaep4096-pss-sha256';
  accountKeyGeneration: number;
  credentialGeneration: number;
};

export type RecoveryWrapV1Context = {
  realm: string;
  accountId: string;
  keyPurpose: 'account-rsa-oaep4096-pss-sha256';
  recoveryPurpose: 'user-account-recovery-key';
  recoveryKeyGeneration: number;
  accountKeyGeneration: number;
};

export type RecoveryPrefsWrapV1Context = {
  realm: string;
  accountId: string;
  keyPurpose: 'preferences-aes256-gcm';
  recoveryPurpose: 'user-account-recovery-key';
  recoveryKeyGeneration: number;
  credentialGeneration: number;
};

export type AttachmentV4BaseContext = {
  realm: string;
  scope: NonmediaScope;
  scopeId: string;
  fileId: string;
  uploaderId: string;
  keyEpoch: number;
};

export type ChannelKeyCapsuleV1Context = {
  realm: string;
  scope: NonmediaScope;
  scopeId: string;
  keyEpoch: number;
  recipientId: string;
  recipientKeyGeneration: number;
  distributorId: string;
  distributorRootDigestBase64: string;
};

export type ParsedCredentialDescriptor = {
  realm: string;
  subjectBase64: string;
  generation: number;
  saltBase64: string;
  mKib: 65536;
  t: 3;
  p: 4;
};

export type AttachmentEnvelopeVersion = 2 | 3;

export type PreparedAttachmentUpload = {
  uploadId: KeyHandle;
  envelopeVersion: AttachmentEnvelopeVersion;
  plaintextBytes: number;
  ciphertextBytes: number;
  chunkSize: 8388608;
  totalChunks: number;
};

export type EncryptedAttachmentChunk = {
  partId: KeyHandle;
  byteLength: number;
};

export type ChunkUploadResponse = {
  status: number;
  body: string;
  retryAfter: string | null;
};

export type CreatedSessionBindingKey = {
  keyId: KeyHandle;
  jwkThumbprint: string;
};

type NativeCrypto = {
  unlockIdentity(
    password: string,
    saltBase64: string,
    wrapped: string,
  ): Promise<unknown>;
  unlockIdentityWithPreferences(
    password: string,
    saltBase64: string,
    wrapped: string,
    keyDerivationAlg: string,
  ): Promise<unknown>;
  createIdentity(password: string): Promise<unknown>;
  publicKeySpki(privateKeyHandle: string): Promise<unknown>;
  generateChannelKey(): Promise<unknown>;
  unwrapChannelKey(wrapped: string, privateKeyHandle: string): Promise<unknown>;
  wrapChannelKey(
    channelKeyHandle: string,
    publicKeySpkiBase64: string,
  ): Promise<unknown>;
  encryptMessage(plaintext: string, channelKeyHandle: string): Promise<unknown>;
  decryptMessage(
    ciphertextBase64: string,
    channelKeyHandle: string,
  ): Promise<unknown>;
  encryptBlob(
    plaintextJson: string,
    preferencesKeyHandle: string,
  ): Promise<unknown>;
  decryptBlob(
    ciphertextBase64: string,
    preferencesKeyHandle: string,
  ): Promise<unknown>;
  releaseKey(handle: string): Promise<unknown>;
  releaseAll(): Promise<unknown>;
  persistIdentity(privateKeyHandle: string, account: string): Promise<unknown>;
  persistIdentityWithPreferences(
    privateKeyHandle: string,
    preferencesKeyHandle: string | null,
    account: string,
  ): Promise<unknown>;
  loadIdentity(
    account: string,
    reason: string,
    allowUI: boolean,
  ): Promise<unknown>;
  loadIdentityWithPreferences(
    account: string,
    reason: string,
    allowUI: boolean,
  ): Promise<unknown>;
  deleteIdentity(account: string): Promise<unknown>;
  saveSession(record: string): Promise<unknown>;
  loadSession(): Promise<unknown>;
  deleteSession(): Promise<unknown>;
  createSessionBindingKey(): Promise<unknown>;
  signSessionRefreshProof(
    keyId: string,
    method: string,
    url: string,
    refreshToken: string | null,
    iatSeconds: number | null,
  ): Promise<unknown>;
  deleteSessionBindingKey(keyId: string): Promise<unknown>;
  deleteAllSessionBindingKeys(): Promise<unknown>;
  parseCredentialDescriptor(
    authenticatedRealm: string,
    descriptorUtf8: string,
  ): Promise<unknown>;
  channelKeyCapsuleLabel(fields: readonly unknown[]): Promise<unknown>;
  deriveSplitCredential(
    password: string,
    descriptorUtf8: string,
    authenticatedRealm: string,
  ): Promise<unknown>;
  computeLegacyLoginProof(
    password: string,
    mKib: number,
    t: number,
    p: number,
    legacySaltBase64: string,
    realm: string,
    subjectBase64: string,
    emailUtf8: string,
    nonceBase64: string,
  ): Promise<unknown>;
  openUpgradeChallenge(
    challengeCiphertextBase64: string,
    ticketBase64: string,
    privateKeyHandle: string,
  ): Promise<unknown>;
  computeUpgradeProof(
    upgradeSecretHandle: string,
    ticketBase64: string,
    submissionFieldsUtf8: readonly string[],
  ): Promise<unknown>;
  rewrapIdentityWithSplitWrapKey(
    privateKeyHandle: string,
    wrapKeyHandle: string,
  ): Promise<unknown>;
  createIdentityKey(): Promise<unknown>;
  unwrapIdentityWithSplitWrapKey(
    wrappedPrivateKeyBase64: string,
    wrapKeyHandle: string,
  ): Promise<unknown>;
  reencryptBlob(
    ciphertextBase64: string,
    fromKeyHandle: string,
    toKeyHandle: string,
  ): Promise<unknown>;
  randomBytes(count: number): Promise<unknown>;
  saveAccountMemory(record: string): Promise<unknown>;
  loadAccountMemory(): Promise<unknown>;
  decryptMessageV1(
    envelope: string,
    channelKeyHandle: string,
    fields: readonly unknown[],
  ): Promise<unknown>;
  decryptBlobV1(
    envelope: string,
    preferencesKeyHandle: string,
    fields: readonly unknown[],
  ): Promise<unknown>;
  unwrapIdentityV1(
    envelope: string,
    wrapKeyHandle: string,
    fields: readonly unknown[],
  ): Promise<unknown>;
  unwrapRecoveryKeysV1(
    privateEnvelope: string,
    privateFields: readonly unknown[],
    prefsEnvelope: string | null,
    prefsFields: readonly unknown[] | null,
    privateSaltBase64: string,
    prefsSaltBase64: string | null,
    recoveryKeyBase58: string,
  ): Promise<unknown>;
  generateRecoveryKey(): Promise<unknown>;
  wrapKeysWithRecoveryKey(
    privateKeyHandle: string,
    preferencesKeyHandle: string | null,
    recoveryKeyBase58: string,
  ): Promise<unknown>;
  unwrapKeysWithRecoveryKey(
    wrappedPrivateKeyBase64: string,
    privateKeySaltBase64: string,
    wrappedPreferencesKeyBase64: string | null,
    preferencesKeySaltBase64: string | null,
    recoveryKeyBase58: string,
  ): Promise<unknown>;
  sha256Base64(utf8Text: string): Promise<unknown>;
  generateDeviceRecoveryKeyPair(): Promise<unknown>;
  deriveDeviceRecoverySession(
    privateKeyHandle: string,
    peerPublicKeyBase64: string,
    canonicalTranscriptUtf8: string,
  ): Promise<unknown>;
  encryptDeviceRecoveryApproval(
    sessionKeyHandle: string,
    privateKeyHandle: string,
    transcriptHashBase64: string,
  ): Promise<unknown>;
  decryptDeviceRecoveryApproval(
    sessionKeyHandle: string,
    payloadBase64: string,
    transcriptHashBase64: string,
  ): Promise<unknown>;
  randomId(): Promise<unknown>;
  copyToClipboard(text: string, sensitive: boolean): Promise<void>;
  pickAttachment(mode: string): Promise<unknown>;
  downloadAttachment(
    url: string,
    headers: Record<string, string>,
    maxBytes: number,
  ): Promise<unknown>;
  decryptAttachment(
    id: string,
    channelKeyHandle: string,
    fileExtension: string,
  ): Promise<unknown>;
  decryptAttachmentV4(
    id: string,
    channelKeyHandle: string,
    fileExtension: string,
    context: AttachmentV4BaseContext,
  ): Promise<unknown>;
  prepareAttachmentUpload(
    sourceUri: string,
    envelopeVersion: number,
    maxPlaintextBytes: number,
  ): Promise<unknown>;
  encryptAttachmentChunk(
    uploadId: string,
    chunkIndex: number,
    channelKeyHandle: string,
  ): Promise<unknown>;
  uploadAttachmentChunk(
    uploadId: string,
    partId: string,
    url: string,
    headers: Record<string, string>,
  ): Promise<unknown>;
  resetAttachmentUpload(uploadId: string): Promise<unknown>;
  disposeAttachmentUpload(uploadId: string): Promise<unknown>;
  readAttachmentText(uri: string, maxBytes: number): Promise<unknown>;
  clearAttachments(): Promise<unknown>;
  attachmentImageSize(uri: string): Promise<unknown>;
  deleteAttachment(uri: string): Promise<unknown>;
  sha384Base64(dataBase64: string): Promise<unknown>;
  sha512Base64(dataBase64: string): Promise<unknown>;
  validateRsa4096EkSpki(spkiBase64: string): Promise<unknown>;
  p384TlsPin(pointBase64: string): Promise<unknown>;
  verifyP384Signature(
    pointBase64: string,
    messageBase64: string,
    signatureBase64: string,
  ): Promise<unknown>;
  signRsaPssSha256(
    privateKeyHandle: string,
    messageBase64: string,
  ): Promise<unknown>;
  verifyRsaPssSha256(
    spkiBase64: string,
    messageBase64: string,
    signatureBase64: string,
  ): Promise<unknown>;
  generateAuthorityDkxKeyPair(): Promise<unknown>;
  openDeviceWrap(
    dkxPrivateKeyHandle: string,
    realmId: string,
    accountId: string,
    recipientDeviceId: string,
    deviceEntryDigestBase64: string,
    epkBase64: string,
    nonceBase64: string,
    ciphertextBase64: string,
    expectRoot: boolean,
    expectedRootPointBase64: string | null,
    expectedEkSpkiBase64: string,
  ): Promise<unknown>;
  sealDeviceWrap(
    realmId: string,
    accountId: string,
    recipientDeviceId: string,
    recipientDkxBase64: string,
    deviceEntryDigestBase64: string,
    ekPrivateKeyHandle: string,
    rootPrivateKeyHandle: string | null,
  ): Promise<unknown>;
  loadAuthorityHead(realmId: string, accountId: string): Promise<unknown>;
  saveAuthorityHead(
    realmId: string,
    accountId: string,
    chainHeadBase64: string,
    deviceHeadBase64: string | null,
    everEnrolled: boolean,
    pinBase64: string,
    acceptedPinBase64: string,
  ): Promise<unknown>;
  loadRealmHighWater(realmId: string): Promise<unknown>;
  saveRealmHighWater(
    realmId: string,
    gen: number,
    serial: number,
    minValid: number,
  ): Promise<unknown>;
  clearAllAuthorityState(): Promise<unknown>;
  shareAttachment?(uri: string): Promise<unknown>;
  previewAttachment?(uri: string): Promise<unknown>;
  saveAttachment?(uri: string): Promise<unknown>;
};

const HANDLE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const BASE64 =
  /^(?=.)(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function native(): NativeCrypto {
  const module = (NativeModules as { ConcordCryptoModule?: NativeCrypto })
    .ConcordCryptoModule;
  if (!module) throw new Error('Concord native crypto is unavailable');
  return module;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid native crypto output');
  }
  return value as Record<string, unknown>;
}

function handle(value: unknown): KeyHandle {
  if (typeof value !== 'string' || !HANDLE.test(value)) {
    throw new Error('Invalid native key handle');
  }
  return value as KeyHandle;
}

function optionalHandle(value: unknown): KeyHandle | null {
  if (value === null || value === undefined) return null;
  return handle(value);
}

function base64(value: unknown): string {
  if (typeof value !== 'string' || !BASE64.test(value)) {
    throw new Error('Invalid native crypto output');
  }
  return value;
}

function base64url43(value: unknown): string {
  if (typeof value !== 'string' || !BASE64URL_43.test(value)) {
    throw new Error('Invalid native crypto output');
  }
  return value;
}

function text(value: unknown): string {
  if (typeof value !== 'string')
    throw new Error('Invalid native crypto output');
  return value;
}

function optionalString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string')
    throw new Error('Invalid native crypto output');
  return value;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('Invalid native crypto output');
  }
  return value;
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean')
    throw new Error('Invalid native crypto output');
  return value;
}

/** Rejects unpaired UTF-16 surrogates before crossing the native bridge (ADR-0051). */
export function assertValidUnicodeScalars(value: string): void {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) {
        throw new Error('Invalid Unicode scalar in password');
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error('Invalid Unicode scalar in password');
    }
  }
}

// MARK: - Identity (backward-compatible + preferences bundle)

export async function unlockIdentity(
  password: string,
  saltBase64: string,
  wrappedPrivateKeyBase64: string,
  keyDerivationAlg: string,
): Promise<KeyHandle> {
  if (keyDerivationAlg !== 'argon2id') {
    throw new Error(
      `Unsupported key derivation: ${keyDerivationAlg || 'none'}`,
    );
  }
  assertValidUnicodeScalars(password);
  return handle(
    await native().unlockIdentity(
      password,
      saltBase64,
      wrappedPrivateKeyBase64,
    ),
  );
}

export async function unlockIdentityWithPreferences(
  password: string,
  saltBase64: string,
  wrappedPrivateKeyBase64: string,
  keyDerivationAlg: KeyDerivationAlg,
): Promise<UnlockedIdentity> {
  if (keyDerivationAlg !== 'argon2id' && keyDerivationAlg !== 'pbkdf2') {
    throw new Error(`Unsupported key derivation: ${String(keyDerivationAlg)}`);
  }
  assertValidUnicodeScalars(password);
  const record = asRecord(
    await native().unlockIdentityWithPreferences(
      password,
      saltBase64,
      wrappedPrivateKeyBase64,
      keyDerivationAlg,
    ),
  );
  return {
    privateKeyHandle: handle(record.privateKeyHandle),
    preferencesKeyHandle: handle(record.preferencesKeyHandle),
    publicKeySpkiBase64: base64(record.publicKeySpkiBase64),
  };
}

export async function createIdentity(
  password: string,
): Promise<CreatedIdentity> {
  assertValidUnicodeScalars(password);
  const record = asRecord(await native().createIdentity(password));
  if (record.keyDerivationAlg !== 'argon2id') {
    throw new Error('Invalid native crypto output');
  }
  return {
    privateKeyHandle: handle(record.privateKeyHandle),
    publicKeySpkiBase64: base64(record.publicKeySpkiBase64),
    wrappedPrivateKeyBase64: base64(record.wrappedPrivateKeyBase64),
    keyDerivationSalt: base64(record.keyDerivationSalt),
    keyDerivationAlg: 'argon2id',
  };
}

export async function publicKeySpki(privateKey: KeyHandle): Promise<string> {
  return base64(await native().publicKeySpki(privateKey));
}

// MARK: - Channel Keys, Messages & Blobs

export async function generateChannelKey(): Promise<KeyHandle> {
  return handle(await native().generateChannelKey());
}

export async function unwrapChannelKey(
  wrappedKeyBase64: string,
  privateKey: KeyHandle,
): Promise<KeyHandle> {
  return handle(await native().unwrapChannelKey(wrappedKeyBase64, privateKey));
}

export async function wrapChannelKey(
  channelKey: KeyHandle,
  publicKeySpkiBase64: string,
): Promise<string> {
  return base64(await native().wrapChannelKey(channelKey, publicKeySpkiBase64));
}

export async function encryptMessage(
  plaintext: string,
  channelKey: KeyHandle,
): Promise<string> {
  return base64(await native().encryptMessage(plaintext, channelKey));
}

export async function decryptMessage(
  ciphertextBase64: string,
  channelKey: KeyHandle,
): Promise<string> {
  return text(await native().decryptMessage(ciphertextBase64, channelKey));
}

export async function encryptBlob(
  plaintextJson: string,
  preferencesKey: KeyHandle,
): Promise<string> {
  return base64(await native().encryptBlob(plaintextJson, preferencesKey));
}

export async function decryptBlob(
  ciphertextBase64: string,
  preferencesKey: KeyHandle,
): Promise<string> {
  return text(await native().decryptBlob(ciphertextBase64, preferencesKey));
}

// MARK: - Biometric Vault

export async function persistIdentity(
  privateKey: KeyHandle,
  account: string,
): Promise<void> {
  await native().persistIdentity(privateKey, account);
}

export async function persistIdentityWithPreferences(
  privateKey: KeyHandle,
  preferencesKey: KeyHandle | null,
  account: string,
): Promise<void> {
  await native().persistIdentityWithPreferences(
    privateKey,
    preferencesKey,
    account,
  );
}

export async function loadIdentity(
  account: string,
  reason: string,
  allowUI = true,
): Promise<KeyHandle> {
  return handle(await native().loadIdentity(account, reason, allowUI));
}

export async function loadIdentityWithPreferences(
  account: string,
  reason: string,
  allowUI = true,
): Promise<LoadedIdentityBundle> {
  const record = asRecord(
    await native().loadIdentityWithPreferences(account, reason, allowUI),
  );
  return {
    privateKeyHandle: handle(record.privateKeyHandle),
    preferencesKeyHandle: optionalHandle(record.preferencesKeyHandle),
    publicKeySpkiBase64: base64(record.publicKeySpkiBase64),
  };
}

export async function deleteIdentity(account: string): Promise<void> {
  await native().deleteIdentity(account);
}

// MARK: - Session Vault & ADR-0050 Hardware DPoP Binding

export async function saveSession(record: string): Promise<void> {
  await native().saveSession(record);
}

export async function loadSession(): Promise<string | null> {
  return optionalString(await native().loadSession());
}

export async function deleteSession(): Promise<void> {
  await native().deleteSession();
}

export async function createSessionBindingKey(): Promise<CreatedSessionBindingKey> {
  const record = asRecord(await native().createSessionBindingKey());
  return {
    keyId: handle(record.keyId),
    jwkThumbprint: base64url43(record.jwkThumbprint),
  };
}

export async function signSessionRefreshProof(
  keyId: KeyHandle,
  method: 'POST',
  url: string,
  refreshToken: string | null,
  iatSeconds: number | null,
): Promise<string> {
  const proof = text(
    await native().signSessionRefreshProof(
      keyId,
      method,
      url,
      refreshToken,
      iatSeconds,
    ),
  );
  if (proof.split('.').length !== 3 || proof.length > 2048) {
    throw new Error('Invalid native crypto output');
  }
  return proof;
}

export async function deleteSessionBindingKey(keyId: KeyHandle): Promise<void> {
  await native().deleteSessionBindingKey(keyId);
}

export async function deleteAllSessionBindingKeys(): Promise<void> {
  await native().deleteAllSessionBindingKeys();
}

// MARK: - ADR-0051 v1 Dormant Readers & Credential Primitives

export async function parseCredentialDescriptor(
  authenticatedRealm: string,
  descriptorUtf8: string,
): Promise<ParsedCredentialDescriptor> {
  const record = asRecord(
    await native().parseCredentialDescriptor(
      authenticatedRealm,
      descriptorUtf8,
    ),
  );
  if (record.mKib !== 65536 || record.t !== 3 || record.p !== 4) {
    throw new Error('Invalid native crypto output');
  }
  return {
    realm: text(record.realm),
    subjectBase64: base64(record.subjectBase64),
    generation: count(record.generation),
    saltBase64: base64(record.saltBase64),
    mKib: 65536,
    t: 3,
    p: 4,
  };
}

export async function channelKeyCapsuleLabel(
  context: ChannelKeyCapsuleV1Context,
): Promise<string> {
  return base64(
    await native().channelKeyCapsuleLabel([
      context.realm,
      context.scope,
      context.scopeId,
      context.keyEpoch,
      context.recipientId,
      context.recipientKeyGeneration,
      context.distributorId,
      context.distributorRootDigestBase64,
    ]),
  );
}

export async function deriveSplitCredential(
  password: string,
  descriptorUtf8: string,
  authenticatedRealm: string,
): Promise<{
  authProofBase64Url: AuthText;
  wrapKeyHandle: KeyHandle;
  preferencesKeyHandle: KeyHandle;
}> {
  assertValidUnicodeScalars(password);
  const record = asRecord(
    await native().deriveSplitCredential(
      password,
      descriptorUtf8,
      authenticatedRealm,
    ),
  );
  return {
    authProofBase64Url: base64url43(record.authProofBase64Url) as AuthText,
    wrapKeyHandle: handle(record.wrapKeyHandle),
    preferencesKeyHandle: handle(record.preferencesKeyHandle),
  };
}

export async function computeLegacyLoginProof(
  password: string,
  params: {
    mKib: number;
    t: number;
    p: number;
    legacySaltBase64: string;
    realm: string;
    subjectBase64: string;
    emailUtf8: string;
    nonceBase64: string;
  },
): Promise<string> {
  assertValidUnicodeScalars(password);
  return base64(
    await native().computeLegacyLoginProof(
      password,
      params.mKib,
      params.t,
      params.p,
      params.legacySaltBase64,
      params.realm,
      params.subjectBase64,
      params.emailUtf8,
      params.nonceBase64,
    ),
  );
}

export async function openUpgradeChallenge(
  challengeCiphertextBase64: string,
  ticketBase64: string,
  privateKey: KeyHandle,
): Promise<KeyHandle> {
  return handle(
    await native().openUpgradeChallenge(
      challengeCiphertextBase64,
      ticketBase64,
      privateKey,
    ),
  );
}

export async function computeUpgradeProof(
  upgradeSecret: KeyHandle,
  ticketBase64: string,
  submissionFieldsUtf8: readonly string[],
): Promise<string> {
  return base64(
    await native().computeUpgradeProof(
      upgradeSecret,
      ticketBase64,
      submissionFieldsUtf8,
    ),
  );
}

export async function rewrapIdentityWithSplitWrapKey(
  privateKey: KeyHandle,
  wrapKey: KeyHandle,
): Promise<string> {
  return base64(
    await native().rewrapIdentityWithSplitWrapKey(privateKey, wrapKey),
  );
}

export type IdentityKey = {
  privateKeyHandle: KeyHandle;
  publicKeySpkiBase64: string;
};

function identityKey(value: unknown): IdentityKey {
  const record = asRecord(value);
  return {
    privateKeyHandle: handle(record.privateKeyHandle),
    publicKeySpkiBase64: base64(record.publicKeySpkiBase64),
  };
}

/** A new account key without a wrap: wrap it with `rewrapIdentityWithSplitWrapKey`. */
export async function createIdentityKey(): Promise<IdentityKey> {
  return identityKey(await native().createIdentityKey());
}

/** Opens an account key that `rewrapIdentityWithSplitWrapKey` wrapped. */
export async function unwrapIdentityWithSplitWrapKey(
  wrappedPrivateKeyBase64: string,
  wrapKey: KeyHandle,
): Promise<IdentityKey> {
  return identityKey(
    await native().unwrapIdentityWithSplitWrapKey(
      wrappedPrivateKeyBase64,
      wrapKey,
    ),
  );
}

/** Moves a document to another preferences key without reading it as text. */
export async function reencryptBlob(
  ciphertextBase64: string,
  fromKey: KeyHandle,
  toKey: KeyHandle,
): Promise<string> {
  return base64(await native().reencryptBlob(ciphertextBase64, fromKey, toKey));
}

export async function randomBase64(size: 16 | 32): Promise<string> {
  const value = base64(await native().randomBytes(size));
  // 16 bytes are 24 characters, 32 bytes are 44.
  if (value.length !== (size === 16 ? 24 : 44))
    throw new Error('Invalid native crypto output');
  return value;
}

/** The record of src/e2ee/accountMemory.ts. Null only when nothing was ever stored. */
export async function loadAccountMemory(): Promise<string | null> {
  return optionalString(await native().loadAccountMemory());
}

export async function saveAccountMemory(record: string): Promise<void> {
  await native().saveAccountMemory(record);
}

export async function decryptMessageV1(
  envelope: string,
  channelKey: KeyHandle,
  context: MessageV1Context,
): Promise<string> {
  return text(
    await native().decryptMessageV1(envelope, channelKey, [
      context.realm,
      context.scope,
      context.scopeId,
      context.messageId,
      context.senderId,
      context.keyEpoch,
      context.contentKind,
    ]),
  );
}

export async function decryptBlobV1(
  envelope: string,
  preferencesKey: KeyHandle,
  context: BlobV1Context,
): Promise<string> {
  return text(
    await native().decryptBlobV1(envelope, preferencesKey, [
      context.realm,
      context.accountId,
      context.blobPurpose,
      context.schemaVersion,
    ]),
  );
}

export async function unwrapIdentityV1(
  envelope: string,
  wrapKey: KeyHandle,
  context: AccountEkWrapV1Context,
): Promise<{ privateKeyHandle: KeyHandle; publicKeySpkiBase64: string }> {
  const record = asRecord(
    await native().unwrapIdentityV1(envelope, wrapKey, [
      context.realm,
      context.accountId,
      context.keyPurpose,
      context.accountKeyGeneration,
      context.credentialGeneration,
    ]),
  );
  return {
    privateKeyHandle: handle(record.privateKeyHandle),
    publicKeySpkiBase64: base64(record.publicKeySpkiBase64),
  };
}

export async function unwrapRecoveryKeysV1(
  privateEnvelope: string,
  privateContext: RecoveryWrapV1Context,
  prefsEnvelope: string | null,
  prefsContext: RecoveryPrefsWrapV1Context | null,
  privateSaltBase64: string,
  prefsSaltBase64: string | null,
  recoveryKeyBase58: string,
): Promise<LoadedIdentityBundle> {
  const record = asRecord(
    await native().unwrapRecoveryKeysV1(
      privateEnvelope,
      [
        privateContext.realm,
        privateContext.accountId,
        privateContext.keyPurpose,
        privateContext.recoveryPurpose,
        privateContext.recoveryKeyGeneration,
        privateContext.accountKeyGeneration,
      ],
      prefsEnvelope,
      prefsContext
        ? [
            prefsContext.realm,
            prefsContext.accountId,
            prefsContext.keyPurpose,
            prefsContext.recoveryPurpose,
            prefsContext.recoveryKeyGeneration,
            prefsContext.credentialGeneration,
          ]
        : null,
      privateSaltBase64,
      prefsSaltBase64,
      recoveryKeyBase58,
    ),
  );
  return {
    privateKeyHandle: handle(record.privateKeyHandle),
    preferencesKeyHandle: optionalHandle(record.preferencesKeyHandle),
    publicKeySpkiBase64: base64(record.publicKeySpkiBase64),
  };
}

// MARK: - Recovery Key & TDR v2

export async function generateRecoveryKey(): Promise<string> {
  return text(await native().generateRecoveryKey());
}

function optionalBase64(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return base64(value);
}

function attachmentFileResult(value: unknown): { uri: string; size: number } {
  const record = asRecord(value);
  if (typeof record.uri !== 'string' || !record.uri.startsWith('file://')) {
    throw new Error('Invalid native crypto output');
  }
  return { uri: record.uri, size: count(record.size) };
}

export async function wrapKeysWithRecoveryKey(
  privateKey: KeyHandle,
  preferencesKey: KeyHandle | null,
  recoveryKeyBase58: string,
): Promise<{
  wrappedPrivateKeyBase64: string;
  privateKeySaltBase64: string;
  wrappedPreferencesKeyBase64: string | null;
  preferencesKeySaltBase64: string | null;
}> {
  const record = asRecord(
    await native().wrapKeysWithRecoveryKey(
      privateKey,
      preferencesKey,
      recoveryKeyBase58,
    ),
  );
  return {
    wrappedPrivateKeyBase64: base64(record.wrappedPrivateKeyBase64),
    privateKeySaltBase64: base64(record.privateKeySaltBase64),
    wrappedPreferencesKeyBase64: optionalBase64(
      record.wrappedPreferencesKeyBase64,
    ),
    preferencesKeySaltBase64: optionalBase64(record.preferencesKeySaltBase64),
  };
}

export async function unwrapKeysWithRecoveryKey(
  wrappedPrivateKeyBase64: string,
  privateKeySaltBase64: string,
  wrappedPreferencesKeyBase64: string | null,
  preferencesKeySaltBase64: string | null,
  recoveryKeyBase58: string,
): Promise<LoadedIdentityBundle> {
  const record = asRecord(
    await native().unwrapKeysWithRecoveryKey(
      wrappedPrivateKeyBase64,
      privateKeySaltBase64,
      wrappedPreferencesKeyBase64,
      preferencesKeySaltBase64,
      recoveryKeyBase58,
    ),
  );
  return {
    privateKeyHandle: handle(record.privateKeyHandle),
    preferencesKeyHandle: optionalHandle(record.preferencesKeyHandle),
    publicKeySpkiBase64: base64(record.publicKeySpkiBase64),
  };
}

export async function sha256Base64(utf8Text: string): Promise<string> {
  return base64(await native().sha256Base64(utf8Text));
}

export async function generateDeviceRecoveryKeyPair(): Promise<{
  privateKeyHandle: KeyHandle;
  publicKeyBase64: string;
  nonceBase64: string;
}> {
  const record = asRecord(await native().generateDeviceRecoveryKeyPair());
  return {
    privateKeyHandle: handle(record.privateKeyHandle),
    publicKeyBase64: base64(record.publicKeyBase64),
    nonceBase64: base64(record.nonceBase64),
  };
}

export async function deriveDeviceRecoverySession(
  privateKey: KeyHandle,
  peerPublicKeyBase64: string,
  canonicalTranscriptUtf8: string,
): Promise<{
  sessionKeyHandle: KeyHandle;
  transcriptHashBase64: string;
  fingerprint: string;
}> {
  const record = asRecord(
    await native().deriveDeviceRecoverySession(
      privateKey,
      peerPublicKeyBase64,
      canonicalTranscriptUtf8,
    ),
  );
  return {
    sessionKeyHandle: handle(record.sessionKeyHandle),
    transcriptHashBase64: base64(record.transcriptHashBase64),
    fingerprint: text(record.fingerprint),
  };
}

export async function encryptDeviceRecoveryApproval(
  sessionKey: KeyHandle,
  privateKey: KeyHandle,
  transcriptHashBase64: string,
): Promise<string> {
  return base64(
    await native().encryptDeviceRecoveryApproval(
      sessionKey,
      privateKey,
      transcriptHashBase64,
    ),
  );
}

export async function decryptDeviceRecoveryApproval(
  sessionKey: KeyHandle,
  payloadBase64: string,
  transcriptHashBase64: string,
): Promise<{ privateKeyHandle: KeyHandle; publicKeySpkiBase64: string }> {
  const record = asRecord(
    await native().decryptDeviceRecoveryApproval(
      sessionKey,
      payloadBase64,
      transcriptHashBase64,
    ),
  );
  return {
    privateKeyHandle: handle(record.privateKeyHandle),
    publicKeySpkiBase64: base64(record.publicKeySpkiBase64),
  };
}

// MARK: - Utilities & Lifecycle

export async function randomId(): Promise<string> {
  const value = await native().randomId();
  if (typeof value !== 'string' || !UUID.test(value))
    throw new Error('Invalid native crypto output');
  return value;
}

export function nativeErrorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('E_CONCORD_CRYPTO')
    ? code
    : null;
}

export async function releaseKey(key: KeyHandle): Promise<void> {
  await native().releaseKey(key);
}

export async function releaseAll(): Promise<void> {
  await native().releaseAll();
}

// MARK: - Attachments (Download, Decrypt, Streaming Upload)

export type DownloadedAttachment = {
  id: string;
  mimeType: string | null;
  keyVersion: string | null;
};

export async function downloadAttachment(
  url: string,
  headers: Record<string, string>,
  maxBytes: number,
): Promise<DownloadedAttachment> {
  const record = asRecord(
    await native().downloadAttachment(url, headers, maxBytes),
  );
  return {
    id: handle(record.id),
    mimeType: optionalString(record.mimeType),
    keyVersion: optionalString(record.keyVersion),
  };
}

export async function decryptAttachment(
  id: string,
  channelKey: KeyHandle,
  fileExtension: string,
): Promise<{ uri: string; size: number }> {
  return attachmentFileResult(
    await native().decryptAttachment(id, channelKey, fileExtension),
  );
}

export async function decryptAttachmentV4(
  id: string,
  channelKey: KeyHandle,
  fileExtension: string,
  context: AttachmentV4BaseContext,
): Promise<{ uri: string; size: number }> {
  return attachmentFileResult(
    await native().decryptAttachmentV4(id, channelKey, fileExtension, context),
  );
}

export async function prepareAttachmentUpload(
  sourceUri: string,
  envelopeVersion: AttachmentEnvelopeVersion,
  maxPlaintextBytes: number,
): Promise<PreparedAttachmentUpload> {
  if (envelopeVersion !== 2 && envelopeVersion !== 3) {
    throw new Error('Unsupported attachment envelope version');
  }
  const record = asRecord(
    await native().prepareAttachmentUpload(
      sourceUri,
      envelopeVersion,
      maxPlaintextBytes,
    ),
  );
  if (
    (record.envelopeVersion !== 2 && record.envelopeVersion !== 3) ||
    record.chunkSize !== 8388608
  ) {
    throw new Error('Invalid native crypto output');
  }
  return {
    uploadId: handle(record.uploadId),
    envelopeVersion: record.envelopeVersion,
    plaintextBytes: count(record.plaintextBytes),
    ciphertextBytes: count(record.ciphertextBytes),
    chunkSize: 8388608,
    totalChunks: count(record.totalChunks),
  };
}

export async function encryptAttachmentChunk(
  uploadId: KeyHandle,
  chunkIndex: number,
  channelKey: KeyHandle,
): Promise<EncryptedAttachmentChunk> {
  const record = asRecord(
    await native().encryptAttachmentChunk(uploadId, chunkIndex, channelKey),
  );
  return {
    partId: handle(record.partId),
    byteLength: count(record.byteLength),
  };
}

export async function uploadAttachmentChunk(
  uploadId: KeyHandle,
  partId: KeyHandle,
  url: string,
  headers: Record<string, string>,
): Promise<ChunkUploadResponse> {
  const record = asRecord(
    await native().uploadAttachmentChunk(uploadId, partId, url, headers),
  );
  return {
    status: count(record.status),
    body: text(record.body),
    retryAfter: optionalString(record.retryAfter),
  };
}

export async function resetAttachmentUpload(
  uploadId: KeyHandle,
): Promise<void> {
  await native().resetAttachmentUpload(uploadId);
}

export async function disposeAttachmentUpload(
  uploadId: KeyHandle,
): Promise<void> {
  await native().disposeAttachmentUpload(uploadId);
}

export async function readAttachmentText(
  uri: string,
  maxBytes: number,
): Promise<string> {
  return text(await native().readAttachmentText(uri, maxBytes));
}

export async function clearAttachments(): Promise<void> {
  await native().clearAttachments();
}

export async function attachmentImageSize(
  uri: string,
): Promise<{ width: number; height: number }> {
  const record = asRecord(await native().attachmentImageSize(uri));
  return { width: count(record.width), height: count(record.height) };
}

export async function deleteAttachment(uri: string): Promise<void> {
  await native().deleteAttachment(uri);
}

export async function shareAttachment(uri: string): Promise<void> {
  const module = native();
  if (!module.shareAttachment) throw new Error('Sharing is not available');
  await module.shareAttachment(uri);
}

export async function previewAttachment(uri: string): Promise<boolean> {
  const module = native();
  if (!module.previewAttachment) throw new Error('Preview is not available');
  return flag(await module.previewAttachment(uri));
}

export async function saveAttachment(uri: string): Promise<boolean> {
  const module = native();
  if (!module.saveAttachment) throw new Error('Saving is not available');
  return flag(await module.saveAttachment(uri));
}

// --- Account-Key Authority v1 (ADR-0045) ---

export type AuthorityDkxKeyPair = {
  privateKeyHandle: KeyHandle;
  publicKeyBase64: string;
};

export type OpenedDeviceWrap = {
  ekPrivateKeyHandle: KeyHandle;
  rootPrivateKeyHandle: KeyHandle | null;
};

export type SealedDeviceWrap = {
  epkBase64: string;
  nonceBase64: string;
  ciphertextBase64: string;
};

export type StoredAuthorityHead = {
  chainHeadBase64: string;
  deviceHeadBase64: string | null;
  everEnrolled: boolean;
  pinBase64: string;
  acceptedPinBase64: string;
};

export type RealmHighWater = {
  gen: number;
  serial: number;
  minValid: number;
};

const LOWER_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function canonicalUuid(value: string, label: string): string {
  if (typeof value !== 'string' || !LOWER_UUID.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function nonNegativeSafeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

export async function sha384Base64(dataBase64: string): Promise<string> {
  return text(await native().sha384Base64(dataBase64));
}

export async function sha512Base64(dataBase64: string): Promise<string> {
  return text(await native().sha512Base64(dataBase64));
}

export async function validateRsa4096EkSpki(
  spkiBase64: string,
): Promise<boolean> {
  return flag(await native().validateRsa4096EkSpki(spkiBase64));
}

export async function p384TlsPin(pointBase64: string): Promise<string> {
  return text(await native().p384TlsPin(pointBase64));
}

export async function verifyP384Signature(
  pointBase64: string,
  messageBase64: string,
  signatureBase64: string,
): Promise<boolean> {
  return flag(
    await native().verifyP384Signature(
      pointBase64,
      messageBase64,
      signatureBase64,
    ),
  );
}

export async function signRsaPssSha256(
  privateKeyHandle: KeyHandle,
  messageBase64: string,
): Promise<string> {
  const sig = text(
    await native().signRsaPssSha256(
      handle(privateKeyHandle),
      messageBase64,
    ),
  );
  if (base64ToBytes(sig).length !== 512) {
    throw new Error('Invalid RSA-PSS signature length');
  }
  return sig;
}

export async function verifyRsaPssSha256(
  spkiBase64: string,
  messageBase64: string,
  signatureBase64: string,
): Promise<boolean> {
  return flag(
    await native().verifyRsaPssSha256(
      spkiBase64,
      messageBase64,
      signatureBase64,
    ),
  );
}

export async function generateAuthorityDkxKeyPair(): Promise<AuthorityDkxKeyPair> {
  const record = asRecord(await native().generateAuthorityDkxKeyPair());
  return {
    privateKeyHandle: handle(record.privateKeyHandle),
    publicKeyBase64: text(record.publicKeyBase64),
  };
}

export async function openDeviceWrap(params: {
  dkxPrivateKeyHandle: KeyHandle;
  realmId: string;
  accountId: string;
  recipientDeviceId: string;
  deviceEntryDigestBase64: string;
  epkBase64: string;
  nonceBase64: string;
  ciphertextBase64: string;
  expectRoot: boolean;
  expectedRootPointBase64: string | null;
  expectedEkSpkiBase64: string;
}): Promise<OpenedDeviceWrap> {
  const record = asRecord(
    await native().openDeviceWrap(
      handle(params.dkxPrivateKeyHandle),
      canonicalUuid(params.realmId, 'realmId'),
      canonicalUuid(params.accountId, 'accountId'),
      canonicalUuid(params.recipientDeviceId, 'recipientDeviceId'),
      params.deviceEntryDigestBase64,
      params.epkBase64,
      params.nonceBase64,
      params.ciphertextBase64,
      params.expectRoot,
      params.expectedRootPointBase64,
      params.expectedEkSpkiBase64,
    ),
  );
  return {
    ekPrivateKeyHandle: handle(record.ekPrivateKeyHandle),
    rootPrivateKeyHandle:
      record.rootPrivateKeyHandle == null
        ? null
        : handle(record.rootPrivateKeyHandle),
  };
}

export async function sealDeviceWrap(params: {
  realmId: string;
  accountId: string;
  recipientDeviceId: string;
  recipientDkxBase64: string;
  deviceEntryDigestBase64: string;
  ekPrivateKeyHandle: KeyHandle;
  rootPrivateKeyHandle: KeyHandle | null;
}): Promise<SealedDeviceWrap> {
  const record = asRecord(
    await native().sealDeviceWrap(
      canonicalUuid(params.realmId, 'realmId'),
      canonicalUuid(params.accountId, 'accountId'),
      canonicalUuid(params.recipientDeviceId, 'recipientDeviceId'),
      params.recipientDkxBase64,
      params.deviceEntryDigestBase64,
      handle(params.ekPrivateKeyHandle),
      params.rootPrivateKeyHandle == null
        ? null
        : handle(params.rootPrivateKeyHandle),
    ),
  );
  return {
    epkBase64: text(record.epkBase64),
    nonceBase64: text(record.nonceBase64),
    ciphertextBase64: text(record.ciphertextBase64),
  };
}

export async function loadAuthorityHead(
  realmId: string,
  accountId: string,
): Promise<StoredAuthorityHead | null> {
  const raw = await native().loadAuthorityHead(
    canonicalUuid(realmId, 'realmId'),
    canonicalUuid(accountId, 'accountId'),
  );
  if (raw == null) return null;
  const record = asRecord(raw);
  return {
    chainHeadBase64: text(record.chainHeadBase64),
    deviceHeadBase64:
      record.deviceHeadBase64 == null ? null : text(record.deviceHeadBase64),
    everEnrolled: flag(record.everEnrolled),
    pinBase64: typeof record.pinBase64 === 'string' ? record.pinBase64 : '',
    acceptedPinBase64:
      typeof record.acceptedPinBase64 === 'string'
        ? record.acceptedPinBase64
        : '',
  };
}

export async function saveAuthorityHead(params: {
  realmId: string;
  accountId: string;
  chainHeadBase64: string;
  deviceHeadBase64: string | null;
  everEnrolled: boolean;
  pinBase64: string;
  acceptedPinBase64: string;
}): Promise<void> {
  await native().saveAuthorityHead(
    canonicalUuid(params.realmId, 'realmId'),
    canonicalUuid(params.accountId, 'accountId'),
    params.chainHeadBase64,
    params.deviceHeadBase64,
    params.everEnrolled,
    params.pinBase64,
    params.acceptedPinBase64,
  );
}

export async function loadRealmHighWater(
  realmId: string,
): Promise<RealmHighWater | null> {
  const raw = await native().loadRealmHighWater(
    canonicalUuid(realmId, 'realmId'),
  );
  if (raw == null) return null;
  const record = asRecord(raw);
  return {
    gen: nonNegativeSafeInt(record.gen as number, 'gen'),
    serial: nonNegativeSafeInt(record.serial as number, 'serial'),
    minValid: nonNegativeSafeInt(record.minValid as number, 'minValid'),
  };
}

export async function saveRealmHighWater(params: {
  realmId: string;
  gen: number;
  serial: number;
  minValid: number;
}): Promise<void> {
  await native().saveRealmHighWater(
    canonicalUuid(params.realmId, 'realmId'),
    nonNegativeSafeInt(params.gen, 'gen'),
    nonNegativeSafeInt(params.serial, 'serial'),
    nonNegativeSafeInt(params.minValid, 'minValid'),
  );
}

export async function clearAllAuthorityState(): Promise<void> {
  await native().clearAllAuthorityState();
}

export type PickedAttachment = {
  uri: string;
  name: string;
  mimeType: string;
  size: number;
};

/** Copies text using the OS clipboard with sensitive/local-only hints enabled by default. */
export async function copyToClipboard(
  value: string,
  options?: { sensitive?: boolean },
): Promise<void> {
  await native().copyToClipboard(value, options?.sensitive ?? true);
}

/** Opens the OS photo/video or document picker and returns staged file metadata, or null on cancel. */
export async function pickAttachment(
  mode: 'file' | 'media' = 'file',
): Promise<PickedAttachment | null> {
  const raw = await native().pickAttachment(mode);
  if (raw == null) return null;
  const record = asRecord(raw);
  const uri = record.uri;
  const name = record.name;
  const mimeType = record.mimeType;
  const size = record.size;
  if (
    typeof uri !== 'string' ||
    uri.length === 0 ||
    typeof name !== 'string' ||
    typeof mimeType !== 'string' ||
    typeof size !== 'number' ||
    !Number.isFinite(size) ||
    size < 0
  ) {
    throw new TypeError('Invalid picked attachment response');
  }
  return { uri, name, mimeType, size };
}

/**
 * Samples a 32x32 downscale of an image natively (no redirects/cookies, 2 MiB and
 * 4096x4096 caps) as straight RGBA bytes. Returns null when the native method is
 * unavailable (e.g. Jest) or decoding fails.
 */
export async function sampleImagePixels(
  uri: string,
  headers?: Record<string, string>,
): Promise<Uint8Array | null> {
  const mod = NativeModules.ConcordCryptoModule as
    | {
        sampleImagePixels?: (
          u: string,
          h: Record<string, string>,
        ) => Promise<unknown>;
      }
    | undefined;
  if (typeof mod?.sampleImagePixels !== 'function') {
    return null;
  }
  const raw = await mod.sampleImagePixels(uri, headers ?? {});
  if (typeof raw !== 'string') return null;
  const pixels = base64ToBytes(raw);
  return pixels.length === 32 * 32 * 4 ? pixels : null;
}

export type LinkPreviewHopResponse = {
  status: number;
  location: string | null;
  contentType: string;
  bodyBase64: string;
  truncated: boolean;
};

/**
 * Performs a single SSRF-checked HTTPS GET hop natively (no redirects, no cookies,
 * Tier 1/Tier 2 egress IP blocking, bounded body size).
 */
export async function fetchLinkPreviewHop(
  url: string,
  headers: Record<string, string>,
  maxBytes: number,
): Promise<LinkPreviewHopResponse> {
  const mod = NativeModules.ConcordCryptoModule as
    | {
        fetchLinkPreviewHop?: (
          u: string,
          h: Record<string, string>,
          m: number,
        ) => Promise<unknown>;
      }
    | undefined;
  if (typeof mod?.fetchLinkPreviewHop !== 'function') {
    throw Object.assign(new Error('Link preview fetcher unavailable'), {
      code: 'E_CONCORD_PREVIEW_UNAVAILABLE',
    });
  }
  const rec = asRecord(await mod.fetchLinkPreviewHop(url, headers, maxBytes));
  return {
    status: count(rec.status),
    location: optionalString(rec.location),
    contentType: typeof rec.contentType === 'string' ? rec.contentType : '',
    bodyBase64: typeof rec.bodyBase64 === 'string' ? rec.bodyBase64 : '',
    truncated: rec.truncated === true,
  };
}
