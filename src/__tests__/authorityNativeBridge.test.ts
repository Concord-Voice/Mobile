import { NativeModules } from 'react-native';
import {
  clearAllAuthorityState,
  generateAuthorityDkxKeyPair,
  type KeyHandle,
  loadAuthorityHead,
  loadRealmHighWater,
  openDeviceWrap,
  p384TlsPin,
  saveAuthorityHead,
  saveRealmHighWater,
  sealDeviceWrap,
  sha384Base64,
  sha512Base64,
  validateRsa4096EkSpki,
  verifyP384Signature,
  verifyRsaPssSha256,
} from '../ConcordCrypto';
import { wrapAttester } from '../ConcordAttest';
import {
  authenticateAppLock,
  DEFAULT_SECURITY_PREFS,
  getSecurityPrefs,
  setSecurityPrefs,
} from '../ConcordSecurity';

const HANDLE = '0F8FAD5B-D9CB-469F-A165-70867728950E' as KeyHandle;
const HANDLE_2 = '1F8FAD5B-D9CB-469F-A165-70867728950E' as KeyHandle;
const REALM = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const DEVICE = '33333333-3333-4333-8333-333333333333';

const nativeModules = NativeModules as typeof NativeModules & {
  ConcordCryptoModule?: Record<string, jest.Mock>;
};

afterEach(() => {
  delete nativeModules.ConcordCryptoModule;
});

describe('Account-Key Authority native bridge wrappers', () => {
  it('validates and forwards stateless primitives and device-wrap handles', async () => {
    nativeModules.ConcordCryptoModule = {
      sha384Base64: jest.fn(async () => 'AAAA'),
      sha512Base64: jest.fn(async () => 'BBBB'),
      validateRsa4096EkSpki: jest.fn(async () => true),
      p384TlsPin: jest.fn(async () => 'CCCC'),
      verifyP384Signature: jest.fn(async () => true),
      verifyRsaPssSha256: jest.fn(async () => false),
      generateAuthorityDkxKeyPair: jest.fn(async () => ({
        privateKeyHandle: HANDLE,
        publicKeyBase64: 'DDDD',
      })),
      openDeviceWrap: jest.fn(async () => ({
        ekPrivateKeyHandle: HANDLE,
        rootPrivateKeyHandle: HANDLE_2,
      })),
      sealDeviceWrap: jest.fn(async () => ({
        epkBase64: 'EEEE',
        nonceBase64: 'FFFF',
        ciphertextBase64: 'GGGG',
      })),
    };

    expect(await sha384Base64('')).toBe('AAAA');
    expect(await sha512Base64('')).toBe('BBBB');
    expect(await validateRsa4096EkSpki('SPKI')).toBe(true);
    expect(await p384TlsPin('POINT')).toBe('CCCC');
    expect(await verifyP384Signature('PT', 'MSG', 'SIG')).toBe(true);
    expect(await verifyRsaPssSha256('SPKI', 'MSG', 'SIG')).toBe(false);
    expect(await generateAuthorityDkxKeyPair()).toEqual({
      privateKeyHandle: HANDLE,
      publicKeyBase64: 'DDDD',
    });
    expect(
      await openDeviceWrap({
        dkxPrivateKeyHandle: HANDLE,
        realmId: REALM,
        accountId: ACCOUNT,
        recipientDeviceId: DEVICE,
        deviceEntryDigestBase64: 'DIG',
        epkBase64: 'EPK',
        nonceBase64: 'NONCE',
        ciphertextBase64: 'CT',
        expectRoot: true,
        expectedRootPointBase64: 'ROOT',
        expectedEkSpkiBase64: 'EK',
      }),
    ).toEqual({
      ekPrivateKeyHandle: HANDLE,
      rootPrivateKeyHandle: HANDLE_2,
    });
    expect(
      await sealDeviceWrap({
        realmId: REALM,
        accountId: ACCOUNT,
        recipientDeviceId: DEVICE,
        recipientDkxBase64: 'DKX',
        deviceEntryDigestBase64: 'DIG',
        ekPrivateKeyHandle: HANDLE,
        rootPrivateKeyHandle: null,
      }),
    ).toEqual({
      epkBase64: 'EEEE',
      nonceBase64: 'FFFF',
      ciphertextBase64: 'GGGG',
    });

    await expect(loadAuthorityHead('BAD-UUID', ACCOUNT)).rejects.toThrow('Invalid realmId');
  });

  it('validates monotonic head & high-water wrappers', async () => {
    nativeModules.ConcordCryptoModule = {
      loadAuthorityHead: jest.fn(async () => ({
        chainHeadBase64: 'CH',
        deviceHeadBase64: null,
        everEnrolled: true,
        pinBase64: 'PIN',
        acceptedPinBase64: '',
      })),
      saveAuthorityHead: jest.fn(async () => null),
      loadRealmHighWater: jest.fn(async () => ({ gen: 1, serial: 5, minValid: 2 })),
      saveRealmHighWater: jest.fn(async () => null),
      clearAllAuthorityState: jest.fn(async () => null),
    };

    expect(await loadAuthorityHead(REALM, ACCOUNT)).toEqual({
      chainHeadBase64: 'CH',
      deviceHeadBase64: null,
      everEnrolled: true,
      pinBase64: 'PIN',
      acceptedPinBase64: '',
    });
    await saveAuthorityHead({
      realmId: REALM,
      accountId: ACCOUNT,
      chainHeadBase64: 'CH',
      deviceHeadBase64: null,
      everEnrolled: true,
      pinBase64: 'PIN',
      acceptedPinBase64: '',
    });
    expect(await loadRealmHighWater(REALM)).toEqual({ gen: 1, serial: 5, minValid: 2 });
    await saveRealmHighWater({ realmId: REALM, gen: 1, serial: 6, minValid: 2 });
    await expect(
      saveRealmHighWater({ realmId: REALM, gen: -1, serial: 0, minValid: 0 }),
    ).rejects.toThrow('Invalid gen');
    await clearAllAuthorityState();
    expect(nativeModules.ConcordCryptoModule.clearAllAuthorityState).toHaveBeenCalledTimes(1);
  });
});

describe('multi-platform ConcordAttest wrapper', () => {
  it('supports Android platform, reason, and requestIntegrityToken', async () => {
    const attester = wrapAttester({
      info: jest.fn(async () => ({
        supported: false,
        platform: 'android',
        version: '0.1.0(1)',
        keyId: null,
        reason: 'sdk_not_linked',
      })),
      generateKey: jest.fn(),
      forgetKey: jest.fn(),
      attestKey: jest.fn(),
      generateAssertion: jest.fn(),
      requestIntegrityToken: jest.fn(async () => 'play-integrity-jwt'),
    });

    expect(await attester.info()).toEqual({
      supported: false,
      platform: 'android',
      version: '0.1.0(1)',
      keyId: null,
      reason: 'sdk_not_linked',
    });
    expect(await attester.requestIntegrityToken?.('Y2hhbA==', '12345')).toBe(
      'play-integrity-jwt',
    );
  });
});

describe('ConcordSecurity bridge wrapper', () => {
  it('falls back to defaults when native module is absent', async () => {
    expect(await getSecurityPrefs()).toEqual(DEFAULT_SECURITY_PREFS);
    await expect(setSecurityPrefs(DEFAULT_SECURITY_PREFS)).resolves.toBeUndefined();
    await expect(authenticateAppLock('Unlock Concord')).rejects.toMatchObject({
      code: 'E_CONCORD_CRYPTO_NOBIOMETRICS',
    });
  });

  it('reads, validates, saves prefs, and delegates app-lock auth', async () => {
    nativeModules.ConcordCryptoModule = {
      getSecurityPrefs: jest.fn(async () => ({
        appLockEnabled: true,
        inactivityTimeoutSec: 60,
        privacyScreenEnabled: false,
      })),
      setSecurityPrefs: jest.fn(async () => null),
      authenticateAppLock: jest.fn(async () => null),
    };

    expect(await getSecurityPrefs()).toEqual({
      appLockEnabled: true,
      inactivityTimeoutSec: 60,
      privacyScreenEnabled: false,
    });
    await setSecurityPrefs({
      appLockEnabled: true,
      inactivityTimeoutSec: 900,
      privacyScreenEnabled: true,
    });
    expect(nativeModules.ConcordCryptoModule.setSecurityPrefs).toHaveBeenCalledWith(
      true,
      900,
      true,
    );
    await expect(
      setSecurityPrefs({
        appLockEnabled: true,
        inactivityTimeoutSec: -5,
        privacyScreenEnabled: true,
      }),
    ).rejects.toThrow('Invalid inactivity timeout');
    await expect(authenticateAppLock('Unlock Concord')).resolves.toBeUndefined();
  });
});
