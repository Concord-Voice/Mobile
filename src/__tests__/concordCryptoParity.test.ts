import { NativeModules } from 'react-native';
import {
  type AttachmentEnvelopeVersion,
  type KeyDerivationAlg,
  type KeyHandle,
  assertValidUnicodeScalars,
  channelKeyCapsuleLabel,
  computeLegacyLoginProof,
  computeUpgradeProof,
  createIdentityKey,
  unwrapIdentityWithSplitWrapKey,
  reencryptBlob,
  randomBase64,
  loadAccountMemory,
  saveAccountMemory,
  createSessionBindingKey,
  decryptAttachmentV4,
  decryptBlob,
  decryptBlobV1,
  decryptDeviceRecoveryApproval,
  decryptMessageV1,
  deleteAllSessionBindingKeys,
  deleteSessionBindingKey,
  deriveDeviceRecoverySession,
  deriveSplitCredential,
  disposeAttachmentUpload,
  encryptAttachmentChunk,
  encryptBlob,
  encryptDeviceRecoveryApproval,
  generateDeviceRecoveryKeyPair,
  generateRecoveryKey,
  loadIdentityWithPreferences,
  openUpgradeChallenge,
  parseCredentialDescriptor,
  persistIdentityWithPreferences,
  prepareAttachmentUpload,
  publicKeySpki,
  resetAttachmentUpload,
  rewrapIdentityWithSplitWrapKey,
  sha256Base64,
  signSessionRefreshProof,
  unlockIdentityWithPreferences,
  unwrapIdentityV1,
  unwrapKeysWithRecoveryKey,
  unwrapRecoveryKeysV1,
  uploadAttachmentChunk,
  wrapKeysWithRecoveryKey,
} from '../ConcordCrypto';

const HANDLE = '0F8FAD5B-D9CB-469F-A165-70867728950E';
const HANDLE_2 = '1F8FAD5B-D9CB-469F-A165-70867728950E';
const HANDLE_3 = '2F8FAD5B-D9CB-469F-A165-70867728950E';
const key = HANDLE as KeyHandle;
const key2 = HANDLE_2 as KeyHandle;
const key3 = HANDLE_3 as KeyHandle;
const B64 = 'AAAA';
const B64URL_43 = 'A'.repeat(43);

const nativeModules = NativeModules as typeof NativeModules & {
  ConcordCryptoModule?: Record<string, jest.Mock>;
};

function install(overrides: Record<string, jest.Mock> = {}) {
  nativeModules.ConcordCryptoModule = { ...overrides };
  return nativeModules.ConcordCryptoModule;
}

afterEach(() => {
  delete nativeModules.ConcordCryptoModule;
});

describe('ConcordCrypto ADR-0050 and ADR-0051 parity wrappers', () => {
  describe('assertValidUnicodeScalars', () => {
    it('accepts valid ASCII, BMP, and surrogate pairs', () => {
      expect(() => assertValidUnicodeScalars('correct-horse')).not.toThrow();
      expect(() => assertValidUnicodeScalars('pw-\uD83D\uDE00-caf\u00E9')).not.toThrow();
    });

    it('rejects lone high, lone low, and reversed surrogates', () => {
      for (const bad of ['abc\uD800def', '\uD83D', 'abc\uDC00def', '\uDC00\uD800']) {
        expect(() => assertValidUnicodeScalars(bad)).toThrow(
          'Invalid Unicode scalar in password',
        );
      }
    });
  });

  describe('identity with preferences and SPKI', () => {
    it('unlockIdentityWithPreferences supports argon2id and pbkdf2 and validates output', async () => {
      const mod = install({
        unlockIdentityWithPreferences: jest.fn().mockResolvedValue({
          privateKeyHandle: HANDLE,
          preferencesKeyHandle: HANDLE_2,
          publicKeySpkiBase64: B64,
        }),
      });

      expect(
        await unlockIdentityWithPreferences('pw', 'AA==', B64, 'argon2id'),
      ).toEqual({
        privateKeyHandle: HANDLE,
        preferencesKeyHandle: HANDLE_2,
        publicKeySpkiBase64: B64,
      });
      expect(
        await unlockIdentityWithPreferences('pw', 'AA==', B64, 'pbkdf2'),
      ).toEqual({
        privateKeyHandle: HANDLE,
        preferencesKeyHandle: HANDLE_2,
        publicKeySpkiBase64: B64,
      });
      expect(mod.unlockIdentityWithPreferences).toHaveBeenNthCalledWith(
        1,
        'pw',
        'AA==',
        B64,
        'argon2id',
      );
      expect(mod.unlockIdentityWithPreferences).toHaveBeenNthCalledWith(
        2,
        'pw',
        'AA==',
        B64,
        'pbkdf2',
      );

      await expect(
        unlockIdentityWithPreferences(
          'pw',
          'AA==',
          B64,
          'scrypt' as KeyDerivationAlg,
        ),
      ).rejects.toThrow('Unsupported key derivation: scrypt');
      await expect(
        unlockIdentityWithPreferences('bad\uD800', 'AA==', B64, 'argon2id'),
      ).rejects.toThrow('Invalid Unicode scalar in password');
      expect(mod.unlockIdentityWithPreferences).toHaveBeenCalledTimes(2);

      mod.unlockIdentityWithPreferences.mockResolvedValueOnce({
        privateKeyHandle: 'bad', // pragma: allowlist secret
        preferencesKeyHandle: HANDLE_2,
        publicKeySpkiBase64: B64,
      });
      await expect(
        unlockIdentityWithPreferences('pw', 'AA==', B64, 'argon2id'),
      ).rejects.toThrow('Invalid native key handle');
    });

    it('publicKeySpki validates its output', async () => {
      const mod = install({ publicKeySpki: jest.fn().mockResolvedValue(B64) });
      expect(await publicKeySpki(key)).toBe(B64);
      mod.publicKeySpki.mockResolvedValueOnce('not-base64!');
      await expect(publicKeySpki(key)).rejects.toThrow(
        'Invalid native crypto output',
      );
    });

    it('persistIdentityWithPreferences and loadIdentityWithPreferences handle null and non-null preferencesKeyHandle', async () => {
      const mod = install({
        persistIdentityWithPreferences: jest.fn().mockResolvedValue(null),
        loadIdentityWithPreferences: jest
          .fn()
          .mockResolvedValueOnce({
            privateKeyHandle: HANDLE,
            preferencesKeyHandle: HANDLE_2,
            publicKeySpkiBase64: B64,
          })
          .mockResolvedValueOnce({
            privateKeyHandle: HANDLE,
            preferencesKeyHandle: null,
            publicKeySpkiBase64: B64,
          }),
      });

      await persistIdentityWithPreferences(key, key2, 'acct-1');
      await persistIdentityWithPreferences(key, null, 'acct-2');
      expect(mod.persistIdentityWithPreferences).toHaveBeenNthCalledWith(
        1,
        HANDLE,
        HANDLE_2,
        'acct-1',
      );
      expect(mod.persistIdentityWithPreferences).toHaveBeenNthCalledWith(
        2,
        HANDLE,
        null,
        'acct-2',
      );

      expect(await loadIdentityWithPreferences('acct-1', 'Unlock')).toEqual({
        privateKeyHandle: HANDLE,
        preferencesKeyHandle: HANDLE_2,
        publicKeySpkiBase64: B64,
      });
      expect(
        await loadIdentityWithPreferences('acct-2', 'Unlock', false),
      ).toEqual({
        privateKeyHandle: HANDLE,
        preferencesKeyHandle: null,
        publicKeySpkiBase64: B64,
      });
      expect(mod.loadIdentityWithPreferences).toHaveBeenNthCalledWith(
        1,
        'acct-1',
        'Unlock',
        true,
      );
      expect(mod.loadIdentityWithPreferences).toHaveBeenNthCalledWith(
        2,
        'acct-2',
        'Unlock',
        false,
      );

      mod.loadIdentityWithPreferences.mockResolvedValueOnce({
        privateKeyHandle: HANDLE,
        preferencesKeyHandle: 'invalid-handle',
        publicKeySpkiBase64: B64,
      });
      await expect(
        loadIdentityWithPreferences('acct-1', 'Unlock'),
      ).rejects.toThrow('Invalid native key handle');
    });
  });

  describe('encrypted blobs', () => {
    it('encryptBlob and decryptBlob validate base64 and string outputs', async () => {
      const mod = install({
        encryptBlob: jest.fn().mockResolvedValue(B64),
        decryptBlob: jest.fn().mockResolvedValue('{"theme":"dark"}'),
      });

      expect(await encryptBlob('{"theme":"dark"}', key2)).toBe(B64);
      expect(mod.encryptBlob).toHaveBeenCalledWith('{"theme":"dark"}', HANDLE_2);
      expect(await decryptBlob(B64, key2)).toBe('{"theme":"dark"}');
      expect(mod.decryptBlob).toHaveBeenCalledWith(B64, HANDLE_2);

      mod.encryptBlob.mockResolvedValueOnce('***');
      mod.decryptBlob.mockResolvedValueOnce(123);
      await expect(encryptBlob('{}', key2)).rejects.toThrow(
        'Invalid native crypto output',
      );
      await expect(decryptBlob(B64, key2)).rejects.toThrow(
        'Invalid native crypto output',
      );
    });
  });

  describe('session binding DPoP primitives', () => {
    it('createSessionBindingKey validates keyId and 43-char base64url thumbprint', async () => {
      const mod = install({
        createSessionBindingKey: jest.fn().mockResolvedValue({
          keyId: HANDLE,
          jwkThumbprint: B64URL_43,
        }),
      });

      expect(await createSessionBindingKey()).toEqual({
        keyId: HANDLE,
        jwkThumbprint: B64URL_43,
      });

      mod.createSessionBindingKey.mockResolvedValueOnce({
        keyId: HANDLE,
        jwkThumbprint: 'short',
      });
      await expect(createSessionBindingKey()).rejects.toThrow(
        'Invalid native crypto output',
      );

      mod.createSessionBindingKey.mockResolvedValueOnce({
        keyId: 'bad',
        jwkThumbprint: B64URL_43,
      });
      await expect(createSessionBindingKey()).rejects.toThrow(
        'Invalid native key handle',
      );
    });

    it('signSessionRefreshProof validates 3-part JWS <= 2048 chars and forwards args', async () => {
      const mod = install({
        signSessionRefreshProof: jest.fn().mockResolvedValue('a.b.c'),
      });

      expect(
        await signSessionRefreshProof(
          key,
          'POST',
          'https://c.test/api/v1/auth/refresh',
          'rt-1',
          1700000000,
        ),
      ).toBe('a.b.c');
      expect(mod.signSessionRefreshProof).toHaveBeenCalledWith(
        HANDLE,
        'POST',
        'https://c.test/api/v1/auth/refresh',
        'rt-1',
        1700000000,
      );

      for (const bad of ['not-a-jws', 'a.b', 'a.b.c.d', `${'a'.repeat(2046)}.b.c`, 99]) {
        mod.signSessionRefreshProof.mockResolvedValueOnce(bad);
        await expect(
          signSessionRefreshProof(
            key,
            'POST',
            'https://c.test/api/v1/auth/login',
            null,
            null,
          ),
        ).rejects.toThrow('Invalid native crypto output');
      }
    });

    it('deleteSessionBindingKey and deleteAllSessionBindingKeys call native', async () => {
      const mod = install({
        deleteSessionBindingKey: jest.fn().mockResolvedValue(null),
        deleteAllSessionBindingKeys: jest.fn().mockResolvedValue(null),
      });

      await deleteSessionBindingKey(key);
      await deleteAllSessionBindingKeys();
      expect(mod.deleteSessionBindingKey).toHaveBeenCalledWith(HANDLE);
      expect(mod.deleteAllSessionBindingKeys).toHaveBeenCalledTimes(1);
    });
  });

  describe('streaming attachment uploads', () => {
    it('prepareAttachmentUpload accepts versions 2 and 3 and rejects version 4', async () => {
      const mod = install({
        prepareAttachmentUpload: jest
          .fn()
          .mockResolvedValueOnce({
            uploadId: HANDLE,
            envelopeVersion: 2,
            plaintextBytes: 1024,
            ciphertextBytes: 1060,
            chunkSize: 8388608,
            totalChunks: 1,
          })
          .mockResolvedValueOnce({
            uploadId: HANDLE_2,
            envelopeVersion: 3,
            plaintextBytes: 2048,
            ciphertextBytes: 2096,
            chunkSize: 8388608,
            totalChunks: 1,
          }),
      });

      expect(await prepareAttachmentUpload('file:///a.bin', 2, 4096)).toEqual({
        uploadId: HANDLE,
        envelopeVersion: 2,
        plaintextBytes: 1024,
        ciphertextBytes: 1060,
        chunkSize: 8388608,
        totalChunks: 1,
      });
      expect(await prepareAttachmentUpload('file:///b.bin', 3, 4096)).toEqual({
        uploadId: HANDLE_2,
        envelopeVersion: 3,
        plaintextBytes: 2048,
        ciphertextBytes: 2096,
        chunkSize: 8388608,
        totalChunks: 1,
      });

      await expect(
        prepareAttachmentUpload(
          'file:///c.bin',
          4 as unknown as AttachmentEnvelopeVersion,
          4096,
        ),
      ).rejects.toThrow('Unsupported attachment envelope version');
      expect(mod.prepareAttachmentUpload).toHaveBeenCalledTimes(2);

      mod.prepareAttachmentUpload.mockResolvedValueOnce({
        uploadId: HANDLE,
        envelopeVersion: 3,
        plaintextBytes: 10,
        ciphertextBytes: 20,
        chunkSize: 1024,
        totalChunks: 1,
      });
      await expect(
        prepareAttachmentUpload('file:///d.bin', 3, 4096),
      ).rejects.toThrow('Invalid native crypto output');
    });

    it('encryptAttachmentChunk, uploadAttachmentChunk, resetAttachmentUpload, and disposeAttachmentUpload', async () => {
      const mod = install({
        encryptAttachmentChunk: jest
          .fn()
          .mockResolvedValue({ partId: HANDLE_2, byteLength: 512 }),
        uploadAttachmentChunk: jest
          .fn()
          .mockResolvedValueOnce({ status: 200, body: 'ok', retryAfter: null })
          .mockResolvedValueOnce({
            status: 429,
            body: 'slow down',
            retryAfter: '5',
          }),
        resetAttachmentUpload: jest.fn().mockResolvedValue(null),
        disposeAttachmentUpload: jest.fn().mockResolvedValue(null),
      });

      expect(await encryptAttachmentChunk(key, 0, key3)).toEqual({
        partId: HANDLE_2,
        byteLength: 512,
      });
      expect(mod.encryptAttachmentChunk).toHaveBeenCalledWith(
        HANDLE,
        0,
        HANDLE_3,
      );

      expect(
        await uploadAttachmentChunk(key, key2, 'https://c.test/up', {
          Authorization: 'Bearer t',
        }),
      ).toEqual({ status: 200, body: 'ok', retryAfter: null });
      expect(
        await uploadAttachmentChunk(key, key2, 'https://c.test/up', {}),
      ).toEqual({ status: 429, body: 'slow down', retryAfter: '5' });

      await resetAttachmentUpload(key);
      await disposeAttachmentUpload(key);
      expect(mod.resetAttachmentUpload).toHaveBeenCalledWith(HANDLE);
      expect(mod.disposeAttachmentUpload).toHaveBeenCalledWith(HANDLE);

      mod.encryptAttachmentChunk.mockResolvedValueOnce({
        partId: HANDLE_2,
        byteLength: -1,
      });
      await expect(encryptAttachmentChunk(key, 0, key3)).rejects.toThrow(
        'Invalid native crypto output',
      );
      mod.uploadAttachmentChunk.mockResolvedValueOnce({
        status: 200,
        body: 7,
        retryAfter: null,
      });
      await expect(
        uploadAttachmentChunk(key, key2, 'https://c.test/up', {}),
      ).rejects.toThrow('Invalid native crypto output');
    });
  });

  describe('ADR-0051 split credential, upgrade, and v1 dormant readers', () => {
    it('parseCredentialDescriptor validates fixed Argon2id parameters', async () => {
      const mod = install({
        parseCredentialDescriptor: jest.fn().mockResolvedValue({
          realm: 'https://c.test',
          subjectBase64: B64,
          generation: 2,
          saltBase64: 'AA==',
          mKib: 65536,
          t: 3,
          p: 4,
        }),
      });

      expect(
        await parseCredentialDescriptor('https://c.test', '{"v":1}'),
      ).toEqual({
        realm: 'https://c.test',
        subjectBase64: B64,
        generation: 2,
        saltBase64: 'AA==',
        mKib: 65536,
        t: 3,
        p: 4,
      });

      mod.parseCredentialDescriptor.mockResolvedValueOnce({
        realm: 'https://c.test',
        subjectBase64: B64,
        generation: 2,
        saltBase64: 'AA==',
        mKib: 1024,
        t: 3,
        p: 4,
      });
      await expect(
        parseCredentialDescriptor('https://c.test', '{"v":1}'),
      ).rejects.toThrow('Invalid native crypto output');
    });

    it('channelKeyCapsuleLabel serializes context fields in canonical order', async () => {
      const mod = install({
        channelKeyCapsuleLabel: jest.fn().mockResolvedValue(B64),
      });

      expect(
        await channelKeyCapsuleLabel({
          realm: 'https://c.test',
          scope: 'dm',
          scopeId: 'dm-1',
          keyEpoch: 3,
          recipientId: 'u-2',
          recipientKeyGeneration: 1,
          distributorId: 'u-1',
          distributorRootDigestBase64: B64,
        }),
      ).toBe(B64);
      expect(mod.channelKeyCapsuleLabel).toHaveBeenCalledWith([
        'https://c.test',
        'dm',
        'dm-1',
        3,
        'u-2',
        1,
        'u-1',
        B64,
      ]);
    });

    it('createIdentityKey, unwrapIdentityWithSplitWrapKey, and reencryptBlob validate outputs', async () => {
      const identity = { privateKeyHandle: HANDLE, publicKeySpkiBase64: B64 };
      const mod = install({
        createIdentityKey: jest.fn().mockResolvedValue(identity),
        unwrapIdentityWithSplitWrapKey: jest.fn().mockResolvedValue(identity),
        reencryptBlob: jest.fn().mockResolvedValue(B64),
      });
      expect(await createIdentityKey()).toEqual(identity);
      expect(await unwrapIdentityWithSplitWrapKey(B64, key2)).toEqual(identity);
      expect(mod.unwrapIdentityWithSplitWrapKey).toHaveBeenCalledWith(B64, key2);
      expect(await reencryptBlob(B64, key, key2)).toBe(B64);
      expect(mod.reencryptBlob).toHaveBeenCalledWith(B64, key, key2);

      for (const bad of [
        { ...identity, privateKeyHandle: 'x' },
        { ...identity, publicKeySpkiBase64: 'not-base64!' },
      ]) {
        mod.createIdentityKey.mockResolvedValueOnce(bad);
        await expect(createIdentityKey()).rejects.toThrow('Invalid native');
        mod.unwrapIdentityWithSplitWrapKey.mockResolvedValueOnce(bad);
        await expect(unwrapIdentityWithSplitWrapKey(B64, key2)).rejects.toThrow(
          'Invalid native',
        );
      }
      mod.reencryptBlob.mockResolvedValueOnce(null);
      await expect(reencryptBlob(B64, key, key2)).rejects.toThrow();
    });

    it('randomBase64 refuses an answer of another length', async () => {
      const sixteen = `${'A'.repeat(22)}==`;
      const mod = install({ randomBytes: jest.fn().mockResolvedValue(sixteen) });
      expect(await randomBase64(16)).toBe(sixteen);
      expect(mod.randomBytes).toHaveBeenCalledWith(16);
      await expect(randomBase64(32)).rejects.toThrow(
        'Invalid native crypto output',
      );
    });

    it('loadAccountMemory tells an empty store from a wrong answer', async () => {
      const mod = install({
        loadAccountMemory: jest.fn().mockResolvedValueOnce(null),
        saveAccountMemory: jest.fn().mockResolvedValue(null),
      });
      expect(await loadAccountMemory()).toBeNull();
      mod.loadAccountMemory.mockResolvedValueOnce('{}');
      expect(await loadAccountMemory()).toBe('{}');
      mod.loadAccountMemory.mockResolvedValueOnce(7);
      await expect(loadAccountMemory()).rejects.toThrow();
      await saveAccountMemory('{}');
      expect(mod.saveAccountMemory).toHaveBeenCalledWith('{}');
    });

    it('deriveSplitCredential, computeLegacyLoginProof, openUpgradeChallenge, computeUpgradeProof, and rewrapIdentityWithSplitWrapKey', async () => {
      const mod = install({
        deriveSplitCredential: jest.fn().mockResolvedValue({
          authProofBase64Url: B64URL_43,
          wrapKeyHandle: HANDLE,
          preferencesKeyHandle: HANDLE_2,
        }),
        computeLegacyLoginProof: jest.fn().mockResolvedValue(B64),
        openUpgradeChallenge: jest.fn().mockResolvedValue(HANDLE_3),
        computeUpgradeProof: jest.fn().mockResolvedValue(B64),
        rewrapIdentityWithSplitWrapKey: jest.fn().mockResolvedValue(B64),
      });

      expect(
        await deriveSplitCredential('pw', '{"v":1}', 'https://c.test'),
      ).toEqual({
        authProofBase64Url: B64URL_43,
        wrapKeyHandle: HANDLE,
        preferencesKeyHandle: HANDLE_2,
      });
      await expect(
        deriveSplitCredential('bad\uD800', '{"v":1}', 'https://c.test'),
      ).rejects.toThrow('Invalid Unicode scalar in password');

      expect(
        await computeLegacyLoginProof('pw', {
          mKib: 65536,
          t: 3,
          p: 4,
          legacySaltBase64: 'AA==',
          realm: 'https://c.test',
          subjectBase64: B64,
          emailUtf8: 'u@example.test',
          nonceBase64: B64,
        }),
      ).toBe(B64);
      expect(mod.computeLegacyLoginProof).toHaveBeenCalledWith(
        'pw',
        65536,
        3,
        4,
        'AA==',
        'https://c.test',
        B64,
        'u@example.test',
        B64,
      );
      await expect(
        computeLegacyLoginProof('bad\uDC00', {
          mKib: 65536,
          t: 3,
          p: 4,
          legacySaltBase64: 'AA==',
          realm: 'https://c.test',
          subjectBase64: B64,
          emailUtf8: 'u@example.test',
          nonceBase64: B64,
        }),
      ).rejects.toThrow('Invalid Unicode scalar in password');

      expect(await openUpgradeChallenge(B64, B64, key)).toBe(HANDLE_3);
      expect(await computeUpgradeProof(key3, B64, ['field-1'])).toBe(B64);
      expect(await rewrapIdentityWithSplitWrapKey(key, key2)).toBe(B64);
      expect(mod.rewrapIdentityWithSplitWrapKey).toHaveBeenCalledWith(
        HANDLE,
        HANDLE_2,
      );
    });

    it('decryptMessageV1, decryptBlobV1, unwrapIdentityV1, unwrapRecoveryKeysV1, and decryptAttachmentV4', async () => {
      const mod = install({
        decryptMessageV1: jest.fn().mockResolvedValue('hello'),
        decryptBlobV1: jest.fn().mockResolvedValue('{"k":1}'),
        unwrapIdentityV1: jest.fn().mockResolvedValue({
          privateKeyHandle: HANDLE,
          publicKeySpkiBase64: B64,
        }),
        unwrapRecoveryKeysV1: jest
          .fn()
          .mockResolvedValueOnce({
            privateKeyHandle: HANDLE,
            preferencesKeyHandle: HANDLE_2,
            publicKeySpkiBase64: B64,
          })
          .mockResolvedValueOnce({
            privateKeyHandle: HANDLE,
            preferencesKeyHandle: null,
            publicKeySpkiBase64: B64,
          }),
        decryptAttachmentV4: jest
          .fn()
          .mockResolvedValue({ uri: 'file:///c/v4.png', size: 64 }),
      });

      expect(
        await decryptMessageV1('env', key, {
          realm: 'https://c.test',
          scope: 'channel',
          scopeId: 'ch-1',
          messageId: 'm-1',
          senderId: 'u-1',
          keyEpoch: 4,
          contentKind: 'message-body',
        }),
      ).toBe('hello');
      expect(mod.decryptMessageV1).toHaveBeenCalledWith('env', HANDLE, [
        'https://c.test',
        'channel',
        'ch-1',
        'm-1',
        'u-1',
        4,
        'message-body',
      ]);

      expect(
        await decryptBlobV1('env', key2, {
          realm: 'https://c.test',
          accountId: 'u-1',
          blobPurpose: 'preferences',
          schemaVersion: 1,
        }),
      ).toBe('{"k":1}');
      expect(mod.decryptBlobV1).toHaveBeenCalledWith('env', HANDLE_2, [
        'https://c.test',
        'u-1',
        'preferences',
        1,
      ]);

      expect(
        await unwrapIdentityV1('env', key3, {
          realm: 'https://c.test',
          accountId: 'u-1',
          keyPurpose: 'account-rsa-oaep4096-pss-sha256',
          accountKeyGeneration: 1,
          credentialGeneration: 2,
        }),
      ).toEqual({
        privateKeyHandle: HANDLE,
        publicKeySpkiBase64: B64,
      });

      const privateCtx = {
        realm: 'https://c.test',
        accountId: 'u-1',
        keyPurpose: 'account-rsa-oaep4096-pss-sha256' as const,
        recoveryPurpose: 'user-account-recovery-key' as const,
        recoveryKeyGeneration: 1,
        accountKeyGeneration: 2,
      };
      const prefsCtx = {
        realm: 'https://c.test',
        accountId: 'u-1',
        keyPurpose: 'preferences-aes256-gcm' as const,
        recoveryPurpose: 'user-account-recovery-key' as const,
        recoveryKeyGeneration: 1,
        credentialGeneration: 3,
      };

      expect(
        await unwrapRecoveryKeysV1(
          'priv-env',
          privateCtx,
          'prefs-env',
          prefsCtx,
          'AA==',
          'AA==',
          'base58-rk',
        ),
      ).toEqual({
        privateKeyHandle: HANDLE,
        preferencesKeyHandle: HANDLE_2,
        publicKeySpkiBase64: B64,
      });
      expect(
        await unwrapRecoveryKeysV1(
          'priv-env',
          privateCtx,
          null,
          null,
          'AA==',
          null,
          'base58-rk',
        ),
      ).toEqual({
        privateKeyHandle: HANDLE,
        preferencesKeyHandle: null,
        publicKeySpkiBase64: B64,
      });

      expect(
        await decryptAttachmentV4('att-1', key, 'png', {
          realm: 'https://c.test',
          scope: 'dm',
          scopeId: 'dm-1',
          fileId: 'f-1',
          uploaderId: 'u-1',
          keyEpoch: 1,
        }),
      ).toEqual({ uri: 'file:///c/v4.png', size: 64 });

      mod.decryptAttachmentV4.mockResolvedValueOnce({
        uri: 'https://c.test/bad',
        size: 64,
      });
      await expect(
        decryptAttachmentV4('att-1', key, 'png', {
          realm: 'https://c.test',
          scope: 'dm',
          scopeId: 'dm-1',
          fileId: 'f-1',
          uploaderId: 'u-1',
          keyEpoch: 1,
        }),
      ).rejects.toThrow('Invalid native crypto output');
    });
  });

  describe('recovery key and TDR v2', () => {
    it('generateRecoveryKey, wrapKeysWithRecoveryKey, unwrapKeysWithRecoveryKey, and sha256Base64', async () => {
      const mod = install({
        generateRecoveryKey: jest.fn().mockResolvedValue('base58-key'),
        wrapKeysWithRecoveryKey: jest
          .fn()
          .mockResolvedValueOnce({
            wrappedPrivateKeyBase64: B64,
            privateKeySaltBase64: 'AA==', // pragma: allowlist secret
            wrappedPreferencesKeyBase64: B64,
            preferencesKeySaltBase64: 'AA==',
          })
          .mockResolvedValueOnce({
            wrappedPrivateKeyBase64: B64,
            privateKeySaltBase64: 'AA==', // pragma: allowlist secret
            wrappedPreferencesKeyBase64: null,
            preferencesKeySaltBase64: null,
          }),
        unwrapKeysWithRecoveryKey: jest
          .fn()
          .mockResolvedValueOnce({
            privateKeyHandle: HANDLE,
            preferencesKeyHandle: HANDLE_2,
            publicKeySpkiBase64: B64,
          })
          .mockResolvedValueOnce({
            privateKeyHandle: HANDLE,
            preferencesKeyHandle: null,
            publicKeySpkiBase64: B64,
          }),
        sha256Base64: jest.fn().mockResolvedValue(B64),
      });

      expect(await generateRecoveryKey()).toBe('base58-key');
      expect(await wrapKeysWithRecoveryKey(key, key2, 'base58-key')).toEqual({
        wrappedPrivateKeyBase64: B64,
        privateKeySaltBase64: 'AA==', // pragma: allowlist secret
        wrappedPreferencesKeyBase64: B64,
        preferencesKeySaltBase64: 'AA==',
      });
      expect(await wrapKeysWithRecoveryKey(key, null, 'base58-key')).toEqual({
        wrappedPrivateKeyBase64: B64,
        privateKeySaltBase64: 'AA==', // pragma: allowlist secret
        wrappedPreferencesKeyBase64: null,
        preferencesKeySaltBase64: null,
      });

      expect(
        await unwrapKeysWithRecoveryKey(B64, 'AA==', B64, 'AA==', 'base58-key'),
      ).toEqual({
        privateKeyHandle: HANDLE,
        preferencesKeyHandle: HANDLE_2,
        publicKeySpkiBase64: B64,
      });
      expect(
        await unwrapKeysWithRecoveryKey(B64, 'AA==', null, null, 'base58-key'),
      ).toEqual({
        privateKeyHandle: HANDLE,
        preferencesKeyHandle: null,
        publicKeySpkiBase64: B64,
      });

      expect(await sha256Base64('transcript')).toBe(B64);
      mod.sha256Base64.mockResolvedValueOnce('not-base64!');
      await expect(sha256Base64('transcript')).rejects.toThrow(
        'Invalid native crypto output',
      );
    });

    it('generateDeviceRecoveryKeyPair, deriveDeviceRecoverySession, encryptDeviceRecoveryApproval, and decryptDeviceRecoveryApproval', async () => {
      const mod = install({
        generateDeviceRecoveryKeyPair: jest.fn().mockResolvedValue({
          privateKeyHandle: HANDLE,
          publicKeyBase64: B64,
          nonceBase64: 'AA==',
        }),
        deriveDeviceRecoverySession: jest.fn().mockResolvedValue({
          sessionKeyHandle: HANDLE_2,
          transcriptHashBase64: B64,
          fingerprint: 'ABCD-1234',
        }),
        encryptDeviceRecoveryApproval: jest.fn().mockResolvedValue(B64),
        decryptDeviceRecoveryApproval: jest.fn().mockResolvedValue({
          privateKeyHandle: HANDLE_3,
          publicKeySpkiBase64: B64,
        }),
      });

      expect(await generateDeviceRecoveryKeyPair()).toEqual({
        privateKeyHandle: HANDLE,
        publicKeyBase64: B64,
        nonceBase64: 'AA==',
      });
      expect(
        await deriveDeviceRecoverySession(key, B64, 'canonical-transcript'),
      ).toEqual({
        sessionKeyHandle: HANDLE_2,
        transcriptHashBase64: B64,
        fingerprint: 'ABCD-1234',
      });
      expect(await encryptDeviceRecoveryApproval(key2, key, B64)).toBe(B64);
      expect(await decryptDeviceRecoveryApproval(key2, B64, B64)).toEqual({
        privateKeyHandle: HANDLE_3,
        publicKeySpkiBase64: B64,
      });

      mod.deriveDeviceRecoverySession.mockResolvedValueOnce({
        sessionKeyHandle: HANDLE_2,
        transcriptHashBase64: B64,
        fingerprint: 123,
      });
      await expect(
        deriveDeviceRecoverySession(key, B64, 'canonical-transcript'),
      ).rejects.toThrow('Invalid native crypto output');
    });
  });
});
