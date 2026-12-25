import { NativeModules } from 'react-native';
import {
  assertPasskeyMfa,
  isPasskeyMfaSupported,
  type PasskeyAssertionResult,
} from '../core/passkey';
import {
  isSsoSupported,
  type SsoSignInResult,
  startNativeSso,
} from '../core/sso';
import {
  type ExpectedSsoCallback,
  isValidPkceVerifier,
  SsoPendingFlow,
  validateSsoCallbackUrl,
} from '../core/ssoCallback';

const nativeModules = NativeModules as {
  ConcordSsoModule?: {
    isSupported?: (provider: string) => boolean;
    signIn?: (
      provider: string,
      serverBase: string,
      nonce: string,
    ) => Promise<SsoSignInResult>;
  };
  ConcordPasskeyModule?: {
    isSupported?: () => boolean;
    assert?: (optionsJson: string) => Promise<PasskeyAssertionResult>;
  };
};

afterEach(() => {
  delete nativeModules.ConcordSsoModule;
  delete nativeModules.ConcordPasskeyModule;
});

describe('isValidPkceVerifier', () => {
  it('accepts valid 43..128 character RFC 7636 verifiers', () => {
    expect(isValidPkceVerifier('a'.repeat(43))).toBe(true);
    expect(isValidPkceVerifier('A9._~-'.repeat(21) + 'ab')).toBe(true);
    expect(isValidPkceVerifier('Z'.repeat(128))).toBe(true);
  });

  it('rejects too-short, too-long, invalid-character, and non-string verifiers', () => {
    expect(isValidPkceVerifier('')).toBe(false);
    expect(isValidPkceVerifier('a'.repeat(42))).toBe(false);
    expect(isValidPkceVerifier('a'.repeat(129))).toBe(false);
    expect(isValidPkceVerifier(`${'a'.repeat(42)}=`)).toBe(false);
    expect(isValidPkceVerifier(`${'a'.repeat(42)}+`)).toBe(false);
    expect(isValidPkceVerifier(`${'a'.repeat(42)}/`)).toBe(false);
    expect(isValidPkceVerifier(`${'a'.repeat(42)} `)).toBe(false);
    expect(isValidPkceVerifier(null as unknown as string)).toBe(false);
  });
});

describe('validateSsoCallbackUrl', () => {
  const VALID_STATE = 'state_token_1234567890_ABCDEF';
  const NOW = 1_000_000;
  const expected: ExpectedSsoCallback = {
    scheme: 'concord',
    host: 'auth',
    path: '/callback',
    state: VALID_STATE,
    expiresAtMs: NOW + 60_000,
  };

  it('accepts a valid callback matching scheme, host, path, state, and code', () => {
    const result = validateSsoCallbackUrl(
      `concord://auth/callback?state=${VALID_STATE}&code=auth-code-123`,
      expected,
      NOW,
    );
    expect(result).toEqual({
      ok: true,
      code: 'auth-code-123',
      state: VALID_STATE,
    });

    const colonSchemeResult = validateSsoCallbackUrl(
      `CONCORD://AUTH/callback?code=c1&state=${VALID_STATE}`,
      { ...expected, scheme: 'concord:' },
      NOW,
    );
    expect(colonSchemeResult).toEqual({
      ok: true,
      code: 'c1',
      state: VALID_STATE,
    });
  });

  it('rejects scheme, host, and path mismatches', () => {
    expect(
      validateSsoCallbackUrl(
        `https://auth/callback?state=${VALID_STATE}&code=c1`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'scheme_mismatch' });

    expect(
      validateSsoCallbackUrl(
        `concord://other-host/callback?state=${VALID_STATE}&code=c1`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'host_mismatch' });

    expect(
      validateSsoCallbackUrl(
        `concord://auth/wrong-path?state=${VALID_STATE}&code=c1`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'path_mismatch' });
  });

  it('rejects embedded credentials and expired callbacks', () => {
    expect(
      validateSsoCallbackUrl(
        `concord://user:pass@auth/callback?state=${VALID_STATE}&code=c1`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'credentials_forbidden' });

    expect(
      validateSsoCallbackUrl(
        `concord://user@auth/callback?state=${VALID_STATE}&code=c1`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'credentials_forbidden' });

    expect(
      validateSsoCallbackUrl(
        `concord://auth/callback?state=${VALID_STATE}&code=c1`,
        expected,
        NOW + 60_001,
      ),
    ).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects missing, invalid, mismatched, and smuggled duplicate state parameters', () => {
    expect(
      validateSsoCallbackUrl('concord://auth/callback?code=c1', expected, NOW),
    ).toEqual({ ok: false, reason: 'missing_state' });

    expect(
      validateSsoCallbackUrl(
        'concord://auth/callback?state=short&code=c1',
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'missing_state' });

    expect(
      validateSsoCallbackUrl(
        'concord://auth/callback?state=different_length_state_value&code=c1',
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'state_mismatch' });

    const sameLenWrongState = `X${VALID_STATE.slice(1)}`;
    expect(
      validateSsoCallbackUrl(
        `concord://auth/callback?state=${sameLenWrongState}&code=c1`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'state_mismatch' });

    // Duplicate ?state= parameter smuggling is rejected (RFC 6749 §3.1).
    expect(
      validateSsoCallbackUrl(
        `concord://auth/callback?state=${sameLenWrongState}&state=${VALID_STATE}&code=c1`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'invalid_url' });

    // Custom scheme with @ in query/path is allowed by parseStrictUri.
    expect(
      validateSsoCallbackUrl(
        `concord://auth/callback?state=${VALID_STATE}&code=c1&hint=a@b.com`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: true, code: 'c1', state: VALID_STATE });
  });

  it('rejects provider errors, missing/oversized codes, oversized URLs, and malformed URLs', () => {
    expect(
      validateSsoCallbackUrl(
        `concord://auth/callback?state=${VALID_STATE}&error=access_denied&code=c1`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'provider_error' });

    expect(
      validateSsoCallbackUrl(
        `concord://auth/callback?state=${VALID_STATE}`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'missing_code' });

    expect(
      validateSsoCallbackUrl(
        `concord://auth/callback?state=${VALID_STATE}&code=${'x'.repeat(1025)}`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'missing_code' });

    expect(
      validateSsoCallbackUrl(
        `concord://auth/callback?state=${VALID_STATE}&code=${'a'.repeat(4096)}`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'invalid_url' });

    expect(validateSsoCallbackUrl('', expected, NOW)).toEqual({
      ok: false,
      reason: 'invalid_url',
    });
    expect(validateSsoCallbackUrl('not a url', expected, NOW)).toEqual({
      ok: false,
      reason: 'invalid_url',
    });
    expect(
      validateSsoCallbackUrl(
        `concord://auth/callback?state=%E0%A4%A&code=c1`,
        expected,
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'invalid_url' });
  });
});

describe('SsoPendingFlow', () => {
  const VALID_STATE = 'pending_flow_state_1234567890';
  const NOW = 2_000_000;
  const expected: ExpectedSsoCallback = {
    scheme: 'concord',
    host: 'auth',
    path: '/callback',
    state: VALID_STATE,
    expiresAtMs: NOW + 30_000,
  };

  it('rejects unsolicited callbacks and invalid states', () => {
    const flow = new SsoPendingFlow();
    expect(
      flow.consume(`concord://auth/callback?state=${VALID_STATE}&code=c1`, NOW),
    ).toEqual({ ok: false, reason: 'state_mismatch' });

    expect(() => flow.start({ ...expected, state: 'too-short' })).toThrow(
      'Invalid SSO state',
    );
  });

  it('consumes a valid callback once and rejects replay', () => {
    const flow = new SsoPendingFlow();
    flow.start(expected);

    // Non-matching callback leaves pending flow active until consumed or cleared.
    expect(
      flow.consume(
        'concord://auth/callback?state=wrong_state_value_12345&code=c1',
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'state_mismatch' });

    expect(
      flow.consume(`concord://auth/callback?state=${VALID_STATE}&code=c1`, NOW),
    ).toEqual({ ok: true, code: 'c1', state: VALID_STATE });

    // Single-use: second consume fails closed.
    expect(
      flow.consume(`concord://auth/callback?state=${VALID_STATE}&code=c1`, NOW),
    ).toEqual({ ok: false, reason: 'state_mismatch' });
  });

  it('clears pending flow on expiry and on explicit clear()', () => {
    const flow = new SsoPendingFlow();
    flow.start(expected);
    expect(
      flow.consume(
        `concord://auth/callback?state=${VALID_STATE}&code=c1`,
        NOW + 30_001,
      ),
    ).toEqual({ ok: false, reason: 'expired' });
    // Subsequent non-expired attempt is also rejected because expiry cleared state.
    expect(
      flow.consume(`concord://auth/callback?state=${VALID_STATE}&code=c1`, NOW),
    ).toEqual({ ok: false, reason: 'state_mismatch' });

    flow.start(expected);
    flow.clear();
    expect(
      flow.consume(`concord://auth/callback?state=${VALID_STATE}&code=c1`, NOW),
    ).toEqual({ ok: false, reason: 'state_mismatch' });
  });
});

describe('native SSO and Passkey capability bridges', () => {
  it('returns false and rejects cleanly when native modules are absent', async () => {
    expect(isSsoSupported('google')).toBe(false);
    expect(isSsoSupported('apple')).toBe(false);
    await expect(
      startNativeSso('google', 'https://chat.example.test', 'nonce-1'),
    ).rejects.toThrow('SSO is not yet available in this build.');

    expect(isPasskeyMfaSupported()).toBe(false);
    await expect(assertPasskeyMfa('{"challenge":"abc"}')).rejects.toThrow(
      'Passkey sign-in is not yet available in this build.',
    );
  });

  it('delegates to NativeModules when mocked and handles unsupported providers/missing methods', async () => {
    const signInResult: SsoSignInResult = {
      idToken: 'id-tok',
      state: 'st-1',
      appleUserData: '{"name":"Alice"}',
    };
    const signIn = jest.fn(async () => signInResult);
    nativeModules.ConcordSsoModule = {
      isSupported: provider => provider === 'apple',
      signIn,
    };

    expect(isSsoSupported('apple')).toBe(true);
    expect(isSsoSupported('google')).toBe(false);
    await expect(
      startNativeSso('apple', 'https://chat.example.test', 'nonce-1'),
    ).resolves.toEqual(signInResult);
    expect(signIn).toHaveBeenCalledWith(
      'apple',
      'https://chat.example.test',
      'nonce-1',
    );
    await expect(
      startNativeSso('google', 'https://chat.example.test', 'nonce-1'),
    ).rejects.toThrow('SSO is not yet available in this build.');

    nativeModules.ConcordSsoModule = {};
    expect(isSsoSupported('apple')).toBe(false);

    const assertionResult: PasskeyAssertionResult = {
      id: 'cred-1',
      rawId: 'cmF3',
      type: 'public-key',
      response: {
        authenticatorData: 'YXV0aA==',
        clientDataJSON: 'Y2xpZW50',
        signature: 'c2ln',
        userHandle: 'dTE=',
      },
    };
    const assertFn = jest.fn(async () => assertionResult);
    nativeModules.ConcordPasskeyModule = {
      isSupported: () => true,
      assert: assertFn,
    };

    expect(isPasskeyMfaSupported()).toBe(true);
    await expect(assertPasskeyMfa('{"challenge":"abc"}')).resolves.toEqual(
      assertionResult,
    );
    expect(assertFn).toHaveBeenCalledWith('{"challenge":"abc"}');

    nativeModules.ConcordPasskeyModule = { isSupported: () => false };
    expect(isPasskeyMfaSupported()).toBe(false);
    await expect(assertPasskeyMfa('{"challenge":"abc"}')).rejects.toThrow(
      'Passkey sign-in is not yet available in this build.',
    );
  });
});
