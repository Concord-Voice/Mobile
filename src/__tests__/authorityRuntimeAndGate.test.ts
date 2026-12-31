/**
 * Unit tests for:
 * - nativeAuthorityBackend (zero globalThis.crypto / structuredClone dependency)
 * - authorityService (fail-closed tamper/rollback, safety number, wrap gate)
 * - e2eeService RecipientKeyGate (blocks CSK wrap on tamper/withhold)
 * - ConcordApi platform-aware attestation (Android Play Integrity & iOS App Attest)
 */
jest.mock('../ConcordCrypto', () => ({
  sha384Base64: jest.fn(),
  sha512Base64: jest.fn(),
  verifyP384Signature: jest.fn(),
  verifyRsaPssSha256: jest.fn(),
  validateRsa4096EkSpki: jest.fn(),
  p384TlsPin: jest.fn(),
  loadAuthorityHead: jest.fn(),
  saveAuthorityHead: jest.fn(),
  loadRealmHighWater: jest.fn(),
  saveRealmHighWater: jest.fn(),
  clearAllAuthorityState: jest.fn(),
  nativeErrorCode: (err: unknown) =>
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '',
  encryptAesGcm: jest.fn(),
  decryptAesGcm: jest.fn(),
  wrapChannelKey: jest.fn(),
  unwrapChannelKey: jest.fn(),
  generateChannelKey: jest.fn(),
  releaseKey: jest.fn(async () => undefined),
}));

import * as ConcordCrypto from '../ConcordCrypto';
import {
  AuthorityTamperError,
  computeSafetyNumberForAccount,
  loadRealmHighWaterOrZero,
  loadVerifiedHeadOrGenesis,
  resetAllAuthorityState,
  verifyRecipientForWrap,
} from '../authority/authorityService';
import {
  getAuthorityCryptoBackend,
  setAuthorityCryptoBackend,
} from '../authority/backend';
import { b64e } from '../authority/bytes';
import { nativeAuthorityBackend } from '../authority/nativeBackend';
import { webCryptoAuthorityBackend } from '../authority/webcryptoBackend';
import type { Attester } from '../ConcordAttest';
import type { KeyHandle } from '../ConcordCrypto';
import { ConcordApi } from '../core/ConcordApi';
import type { VerifiedStatus } from '../authority/status';
import { e2eeService } from '../e2ee/e2eeService';
import { signInFields } from './support/signInFields';

// clientVersionCheck.test.ts covers the check that comes before a password.
beforeEach(() => {
  jest
    .spyOn(
      ConcordApi.prototype as unknown as {
        requireSupportedVersion(): Promise<void>;
      },
      'requireSupportedVersion',
    )
    .mockResolvedValue();
});

const mockedCrypto = jest.mocked(ConcordCrypto);

describe('nativeAuthorityBackend', () => {
  afterEach(() => {
    setAuthorityCryptoBackend(null);
    jest.clearAllMocks();
  });

  it('throws when no backend is configured', () => {
    setAuthorityCryptoBackend(null);
    expect(() => getAuthorityCryptoBackend()).toThrow(
      'AuthorityCryptoBackend not configured',
    );
  });

  it('delegates all 6 primitives to ConcordCrypto without globalThis.crypto', async () => {
    const out48 = new Uint8Array(48).fill(0xab);
    const out64 = new Uint8Array(64).fill(0xcd);
    mockedCrypto.sha384Base64.mockResolvedValue(b64e(out48));
    mockedCrypto.sha512Base64.mockResolvedValue(b64e(out64));
    mockedCrypto.verifyP384Signature.mockResolvedValue(true);
    mockedCrypto.verifyRsaPssSha256.mockResolvedValue(true);
    mockedCrypto.validateRsa4096EkSpki.mockResolvedValue(true);
    mockedCrypto.p384TlsPin.mockResolvedValue(b64e(out48));

    const g = globalThis as unknown as { crypto?: unknown };
    const origCrypto = g.crypto;
    Object.defineProperty(globalThis, 'crypto', {
      value: undefined,
      configurable: true,
    });
    try {
      const data = new Uint8Array([1, 2, 3]);
      const p384Point = new Uint8Array(97);
      p384Point[0] = 0x04;
      expect(await nativeAuthorityBackend.sha384(data)).toEqual(out48);
      expect(await nativeAuthorityBackend.sha512(data)).toEqual(out64);
      expect(
        await nativeAuthorityBackend.verifyP384(
          p384Point,
          data,
          new Uint8Array(96),
        ),
      ).toBe(true);
      expect(
        await nativeAuthorityBackend.verifyLegacyPSS(
          new Uint8Array(550),
          data,
          new Uint8Array(512),
        ),
      ).toBe(true);
      expect(
        await nativeAuthorityBackend.checkEkSpki(new Uint8Array(550)),
      ).toBe(true);
      expect(await nativeAuthorityBackend.tlsPin(p384Point)).toEqual(out48);
    } finally {
      Object.defineProperty(globalThis, 'crypto', {
        value: origCrypto,
        configurable: true,
      });
    }
  });
});

describe('authorityService', () => {
  beforeEach(() => {
    setAuthorityCryptoBackend(webCryptoAuthorityBackend);
  });

  afterEach(() => {
    setAuthorityCryptoBackend(null);
    jest.clearAllMocks();
  });

  it('returns genesis head when no persisted head exists', async () => {
    mockedCrypto.loadAuthorityHead.mockResolvedValue(null);
    const loaded = await loadVerifiedHeadOrGenesis('realm-1', 'user-1');
    expect(loaded.head.head_result.length).toBe(0);
    expect(loaded.memory.everEnrolled).toBe(false);
    expect(loaded.deviceHeadBase64).toBeNull();
  });

  it('maps native HEADTAMPERED to AuthorityTamperError', async () => {
    mockedCrypto.loadAuthorityHead.mockRejectedValue({
      code: 'E_CONCORD_CRYPTO_HEADTAMPERED',
      message: 'hmac mismatch',
    });
    await expect(
      loadVerifiedHeadOrGenesis('realm-1', 'user-1'),
    ).rejects.toBeInstanceOf(AuthorityTamperError);
  });

  it('maps native ROLLBACKREFUSED on high-water load to AuthorityTamperError', async () => {
    mockedCrypto.loadRealmHighWater.mockRejectedValue({
      code: 'E_CONCORD_CRYPTO_ROLLBACKREFUSED',
      message: 'rollback',
    });
    await expect(loadRealmHighWaterOrZero('realm-1')).rejects.toMatchObject({
      name: 'AuthorityTamperError',
      code: 'E_CONCORD_CRYPTO_ROLLBACKREFUSED',
    });
  });

  it('computes 12-group safety number for valid 48-byte pin digest and null otherwise', async () => {
    const accountId = '11111111-1111-4111-8111-111111111111';
    const valid = await computeSafetyNumberForAccount(
      accountId,
      new Uint8Array(48).fill(7),
    );
    expect(valid).toMatch(/^\d{5}( \d{5}){11}$/);
    expect(
      await computeSafetyNumberForAccount(accountId, new Uint8Array(10)),
    ).toBeNull();
    expect(
      await computeSafetyNumberForAccount('not-a-uuid', new Uint8Array(48)),
    ).toBeNull();
  });

  it('verifyRecipientForWrap fails closed on tampered head', async () => {
    mockedCrypto.loadAuthorityHead.mockRejectedValue({
      code: 'E_CONCORD_CRYPTO_HEADTAMPERED',
      message: 'bad hmac',
    });
    await expect(
      verifyRecipientForWrap(
        'realm-1',
        'bob',
        b64e(new Uint8Array(550)),
        {
          reason: 'ok',
          status: null,
          pin: new Uint8Array(0),
          segment: '',
          acceptedPin: false,
        } as VerifiedStatus,
      ),
    ).rejects.toBeInstanceOf(AuthorityTamperError);
  });

  it('verifyRecipientForWrap returns null for malformed SPKI base64', async () => {
    mockedCrypto.loadAuthorityHead.mockResolvedValue(null);
    const result = await verifyRecipientForWrap(
      'realm-1',
      'bob',
      '!!!not-valid-base64!!!',
      {
        reason: 'ok',
        status: null,
        pin: new Uint8Array(0),
        segment: '',
        acceptedPin: false,
      } as VerifiedStatus,
    );
    expect(result).toBeNull();
  });

  it('resetAllAuthorityState clears native authority store', async () => {
    mockedCrypto.clearAllAuthorityState.mockResolvedValue(undefined);
    await resetAllAuthorityState();
    expect(mockedCrypto.clearAllAuthorityState).toHaveBeenCalledTimes(1);
  });
});

describe('e2eeService RecipientKeyGate', () => {
  afterEach(() => {
    e2eeService.setRecipientKeyGate(null);
    jest.clearAllMocks();
  });

  it('rejects wrapKeyForMember when gate rejects', async () => {
    const gate = jest
      .fn()
      .mockRejectedValue(
        new AuthorityTamperError(
          'E_CONCORD_CRYPTO_HEADTAMPERED',
          'Tampered head',
        ),
      );
    e2eeService.setRecipientKeyGate(gate);

    await expect(
      e2eeService.wrapKeyForMember('chan-1', 'spki', 1, 'bob'),
    ).rejects.toBeInstanceOf(AuthorityTamperError);
    expect(gate).toHaveBeenCalledWith('bob', 'spki');
    expect(mockedCrypto.wrapChannelKey).not.toHaveBeenCalled();
  });

  it('proceeds to native wrap when gate returns approved SPKI', async () => {
    const gate = jest.fn().mockResolvedValue('verified-spki');
    e2eeService.setRecipientKeyGate(gate);
    const keySpy = jest
      .spyOn(e2eeService, 'getChannelKeyByVersion')
      .mockResolvedValue('csk-handle' as unknown as KeyHandle);
    mockedCrypto.wrapChannelKey.mockResolvedValue('wrapped-b64');

    await e2eeService.wrapKeyForMember('chan-1', 'spki', 1, 'bob');
    expect(gate).toHaveBeenCalledWith('bob', 'spki');
    expect(mockedCrypto.wrapChannelKey).toHaveBeenCalledWith(
      'csk-handle',
      'verified-spki',
    );
    keySpy.mockRestore();
  });

  it('createChannelKeys skips recipients refused by gate', async () => {
    const gate = jest
      .fn()
      .mockImplementation(async (userId: string) =>
        userId === 'bob' ? null : `verified-${userId}`,
      );
    e2eeService.setRecipientKeyGate(gate);
    mockedCrypto.generateChannelKey.mockResolvedValue(
      'new-csk' as unknown as KeyHandle,
    );
    mockedCrypto.wrapChannelKey.mockResolvedValue('wrapped-b64');

    const map = await e2eeService.createChannelKeys(
      new Map([
        ['alice', 'spki-alice'],
        ['bob', 'spki-bob'],
      ]),
    );
    expect(map.has('alice')).toBe(true);
    expect(map.has('bob')).toBe(false);
    expect(mockedCrypto.wrapChannelKey).toHaveBeenCalledWith(
      'new-csk',
      'verified-alice',
    );
  });
});

describe('ConcordApi platform-aware attestation', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function mockJsonResponse(body: unknown) {
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  }

  function makeLoginResponse() {
    return {
      access_token: 'a1',
      refresh_token: 'r1',
      session_id: 's1',
      user: { id: 'u1' },
      e2ee_keys: {
        wrapped_private_key: 'V1JBUA==', // pragma: allowlist secret
        key_derivation_salt: 'U0FMVA==',
        key_derivation_alg: 'argon2id',
      },
    };
  }

  it('sends Android Play Integrity token to /attestation/verify', async () => {
    const fetchMock = jest.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/login')) {
        return mockJsonResponse(makeLoginResponse());
      }
      if (url.endsWith('/attestation/challenge')) {
        return mockJsonResponse({ challenge: 'nonce-123', ttl_seconds: 300 });
      }
      if (url.endsWith('/attestation/verify')) {
        return mockJsonResponse({ attestation_token: 'att-tok-1' });
      }
      return mockJsonResponse({});
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const api = new ConcordApi('https://api.example.test', 'machine-1');
    const attester: Attester = {
      info: async () => ({
        supported: true,
        platform: 'android',
        version: '1.0.0',
        keyId: null,
      }),
      generateKey: async () => 'unused',
      attestKey: async () => 'unused',
      generateAssertion: async () => 'unused',
      forgetKey: async () => undefined,
      requestIntegrityToken: async (nonce: string) => `token-for-${nonce}`,
    };
    api.attester = attester;

    await api.login(signInFields('a@b.c'));
    await api.attest();

    const verifyCall = fetchMock.mock.calls.find(c =>
      String(c[0]).endsWith('/attestation/verify'),
    );
    expect(verifyCall).toBeDefined();
    expect(JSON.parse(verifyCall![1].body)).toEqual({
      version: '1.0.0',
      platform: 'android',
      machine_id: 'machine-1',
      challenge: 'nonce-123',
      integrity_token: 'token-for-nonce-123',
    });
  });

  it('throws descriptive error when attestation is unsupported', async () => {
    const fetchMock = jest.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/login')) {
        return mockJsonResponse(makeLoginResponse());
      }
      return mockJsonResponse({});
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const api = new ConcordApi('https://api.example.test', 'machine-1');
    api.attester = {
      info: async () => ({
        supported: false,
        platform: 'android',
        version: '1.0.0',
        keyId: null,
        reason: 'sdk_not_linked',
      }),
      generateKey: async () => 'unused',
      attestKey: async () => 'unused',
      generateAssertion: async () => 'unused',
      forgetKey: async () => undefined,
    };
    await api.login(signInFields('a@b.c'));
    await expect(api.attest()).rejects.toThrow(
      'Client attestation unavailable: sdk_not_linked',
    );
  });

  it('throws descriptive error when Android integrity bridge is missing', async () => {
    const fetchMock = jest.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/auth/login')) {
        return mockJsonResponse(makeLoginResponse());
      }
      return mockJsonResponse({});
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const api = new ConcordApi('https://api.example.test', 'machine-1');
    api.attester = {
      info: async () => ({
        supported: true,
        platform: 'android',
        version: '1.0.0',
        keyId: null,
      }),
      generateKey: async () => 'unused',
      attestKey: async () => 'unused',
      generateAssertion: async () => 'unused',
      forgetKey: async () => undefined,
    };
    await api.login(signInFields('a@b.c'));
    await expect(api.attest()).rejects.toThrow(
      'Client attestation unavailable: sdk_not_linked',
    );
  });
});
