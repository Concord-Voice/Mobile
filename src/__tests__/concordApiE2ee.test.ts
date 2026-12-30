import type { Attester } from '../ConcordAttest';
import {
  ConcordApi,
  type Fetch,
} from '../core/ConcordApi';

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

const ORIGIN = 'https://api.example.test';
const BASE = `${ORIGIN}/api/v1`;
const MACHINE_ID = '00000000-0000-4000-8000-000000000002';

type QueuedResponse = {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
};

function makeResponse(item: QueuedResponse): Response {
  const ok = item.status >= 200 && item.status < 300;
  const headerMap = new Map<string, string>(
    Object.entries(item.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    ok,
    status: item.status,
    headers: {
      get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
    },
    json: async () => item.body ?? {},
  } as unknown as Response;
}

function makeApi(queue: QueuedResponse[], attester?: Attester) {
  const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
  let idx = 0;
  const fetchImpl: Fetch = jest.fn(async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const rawBody = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers,
      body: rawBody ? JSON.parse(rawBody) : undefined,
    });
    const next = queue[idx++];
    if (!next) throw new Error(`Unexpected fetch #${idx}: ${url}`);
    return makeResponse(next);
  }) as unknown as Fetch;

  const api = new ConcordApi(ORIGIN, MACHINE_ID, fetchImpl);
  if (attester) api.attester = attester;
  return { api, calls };
}

async function signInApi(api: ConcordApi) {
  await api.login('alice@example.test', 'password123');
}

const LOGIN_OK: QueuedResponse = {
  status: 200,
  body: {
    user: { id: 'user-1', email: 'alice@example.test' },
    access_token: 'tok-1',
    refresh_token: 'ref-1',
    session_id: 'sess-1',
    expires_in: 3600,
    e2ee_keys: {
      wrapped_private_key: 'wrap', // pragma: allowlist secret
      key_derivation_salt: 'salt',
      key_derivation_alg: 'argon2id',
    },
  },
};

const REFRESH_OK: QueuedResponse = {
  status: 200,
  body: {
    access_token: 'tok-2',
    refresh_token: 'ref-2',
    session_id: 'sess-1',
    expires_in: 3600,
  },
};

describe('ConcordApi E2EE & recovery methods', () => {
  it('exposes apiOrigin and apiBase getters', () => {
    const { api } = makeApi([]);
    expect(api.apiOrigin).toBe(ORIGIN);
    expect(api.apiBase).toBe(BASE);
  });

  it('e2eeRawRequest returns ok responses and non-2xx responses without throwing', async () => {
    const { api } = makeApi([
      LOGIN_OK,
      { status: 200, body: { value: 42 }, headers: { 'Retry-After': '0' } },
      { status: 409, body: { code: 'STALE', current_version: 5 }, headers: { 'Retry-After': '7' } },
    ]);
    await signInApi(api);

    const okRes = await api.e2eeRawRequest('GET', '/e2ee/test');
    expect(okRes).toEqual({ status: 200, ok: true, retryAfter: '0', data: { value: 42 } });

    const conflictRes = await api.e2eeRawRequest('POST', '/e2ee/rotate', { version: 4 });
    expect(conflictRes).toEqual({
      status: 409,
      ok: false,
      retryAfter: '7',
      data: { code: 'STALE', current_version: 5 },
    });
  });

  it('e2eeRawRequest retries once on 401 via refresh and on 403 attestation challenge', async () => {
    const attester: Attester = {
      info: jest.fn(async () => ({ supported: true, version: '1.0.0(1)', keyId: 'key-1' })),
      generateKey: jest.fn(async () => 'key-1'),
      forgetKey: jest.fn(async () => {}),
      attestKey: jest.fn(async () => 'attest-proof'),
      generateAssertion: jest.fn(async () => 'assert-proof'),
    };
    const { api } = makeApi(
      [
        LOGIN_OK,
        { status: 401, body: { code: 'UNAUTHORIZED' } },
        REFRESH_OK,
        { status: 200, body: { ok: true } },
        { status: 403, body: { code: 'ATTESTATION_MISSING' } },
        { status: 200, body: { challenge: 'Y2hhbA==' } },
        { status: 200, body: { attestation_token: 'attest-token' } },
        { status: 200, body: { attested: true } },
      ],
      attester,
    );
    await signInApi(api);

    const res401 = await api.e2eeRawRequest('GET', '/e2ee/after-401');
    expect(res401.ok).toBe(true);
    expect(res401.data).toEqual({ ok: true });

    const res403 = await api.e2eeRawRequest('POST', '/e2ee/after-403', { x: 1 });
    expect(res403.ok).toBe(true);
    expect(res403.data).toEqual({ attested: true });
    expect(attester.generateAssertion).toHaveBeenCalledTimes(1);
  });

  it('e2eeRawRequest does not refresh when refreshOn401 is false', async () => {
    const { api } = makeApi([
      LOGIN_OK,
      { status: 401, body: { code: 'UNAUTHORIZED' } },
    ]);
    await signInApi(api);

    const res = await api.e2eeRawRequest('GET', '/e2ee/no-refresh', undefined, {
      refreshOn401: false,
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
  });

  it('propagates caller AbortSignal (pre-aborted and mid-flight)', async () => {
    let notifyStarted!: () => void;
    const started = new Promise<void>(resolve => {
      notifyStarted = resolve;
    });
    const fetchImpl: Fetch = jest.fn(async (_input, init) => {
      if (init?.signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      notifyStarted();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('mid-flight aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }) as unknown as Fetch;
    const api = new ConcordApi(ORIGIN, MACHINE_ID, fetchImpl);

    const pre = new AbortController();
    pre.abort();
    await expect(
      api.e2eeRawRequest('GET', '/e2ee/pre', undefined, { signal: pre.signal }),
    ).rejects.toThrow('aborted');

    const mid = new AbortController();
    const pending = api.e2eeRawRequest('GET', '/e2ee/mid', undefined, { signal: mid.signal });
    await started;
    mid.abort();
    await expect(pending).rejects.toThrow('mid-flight aborted');

    const timeoutApi = new ConcordApi(ORIGIN, MACHINE_ID, fetchImpl, 20);
    await expect(timeoutApi.e2eeRawRequest('GET', '/e2ee/hang')).rejects.toThrow(
      'Concord API request timed out',
    );
  });

  it('attachmentUploadHeaders refreshes session and sets octet-stream content type', async () => {
    const { api } = makeApi([LOGIN_OK]);
    await signInApi(api);
    const headers = await api.attachmentUploadHeaders();
    expect(headers['Content-Type']).toBe('application/octet-stream');
    expect(headers.Authorization).toBe('Bearer tok-1');
  });

  it('recoveryVerify parses mfa, minimal verified, and full optional verified payloads', async () => {
    const { api } = makeApi([
      {
        status: 200,
        body: {
          mfa_required: true,
          mfa_challenge_token: 'chal-1',
          methods: ['totp', 123],
        },
      },
      {
        status: 200,
        body: {
          recovery_token: 'rec-min',
          has_recovery_key: false,
        },
      },
      {
        status: 200,
        body: {
          recovery_token: 'rec-full',
          has_recovery_key: true,
          has_trusted_devices: true,
          recovery_wrapped_private_key: 'wrap-pk', // pragma: allowlist secret
          recovery_key_salt: 'salt-pk',
          recovery_wrapped_prefs_key: 'wrap-prefs', // pragma: allowlist secret
          recovery_prefs_key_salt: 'salt-prefs',
        },
      },
    ]);

    expect(await api.recoveryVerify({ token: 't' })).toEqual({
      kind: 'mfa',
      challengeToken: 'chal-1',
      methods: ['totp'],
    });
    expect(await api.recoveryVerify({ email: 'a@b.c', code: '123456' })).toEqual({
      kind: 'verified',
      recoveryToken: 'rec-min',
      hasRecoveryKey: false,
    });
    expect(await api.recoveryVerify({ token: 't2' })).toEqual({
      kind: 'verified',
      recoveryToken: 'rec-full',
      hasRecoveryKey: true,
      hasTrustedDevices: true,
      recoveryWrappedPrivateKey: 'wrap-pk', // pragma: allowlist secret
      recoveryKeySalt: 'salt-pk',
      recoveryWrappedPrefsKey: 'wrap-prefs', // pragma: allowlist secret
      recoveryPrefsKeySalt: 'salt-prefs',
    });
  });

  it('verifyRecoveryMfaDetailed returns full parsed verified payload', async () => {
    const { api, calls } = makeApi([
      {
        status: 200,
        body: {
          recovery_token: 'rec-mfa',
          has_recovery_key: true,
          has_trusted_devices: true,
          recovery_wrapped_private_key: 'wpk', // pragma: allowlist secret
          recovery_key_salt: 'spk',
        },
      },
    ]);
    const res = await api.verifyRecoveryMfaDetailed('chal-1', 'totp', '123456');
    expect(res).toEqual({
      kind: 'verified',
      recoveryToken: 'rec-mfa',
      hasRecoveryKey: true,
      hasTrustedDevices: true,
      recoveryWrappedPrivateKey: 'wpk', // pragma: allowlist secret
      recoveryKeySalt: 'spk',
    });
    expect(calls[0].body).toEqual({
      mfa_challenge_token: 'chal-1',
      method: 'totp',
      code: '123456',
    });
  });

  it('recoveryResetPassword sends argon2id payload', async () => {
    const { api, calls } = makeApi([{ status: 200, body: {} }]);
    await api.recoveryResetPassword({
      recoveryToken: 'rec-1',
      newPassword: 'new-password-123', // pragma: allowlist secret
      wrappedPrivateKey: 'wpk', // pragma: allowlist secret
      keyDerivationSalt: 'spk',
    });
    expect(calls[0].url).toBe(`${BASE}/auth/recovery/reset-password`);
    expect(calls[0].body).toEqual({
      recovery_token: 'rec-1',
      new_password: 'new-password-123', // pragma: allowlist secret
      wrapped_private_key: 'wpk', // pragma: allowlist secret
      key_derivation_salt: 'spk',
      key_derivation_alg: 'argon2id',
    });
  });

  it('putRecoveryKey returns ok and extracts code or error fallback', async () => {
    const { api } = makeApi([
      LOGIN_OK,
      { status: 200, body: {} },
      { status: 400, body: { code: 'BAD_BLOB' } },
      { status: 422, body: { error: 'INVALID_SALT' } },
      { status: 500, body: {} },
    ]);
    await signInApi(api);

    const payload = {
      recovery_wrapped_private_key: 'wpk', // pragma: allowlist secret
      recovery_key_salt: 'spk',
    };
    expect(await api.putRecoveryKey(payload)).toEqual({ ok: true, status: 200, code: undefined });
    expect(await api.putRecoveryKey(payload)).toEqual({ ok: false, status: 400, code: 'BAD_BLOB' });
    expect(await api.putRecoveryKey(payload)).toEqual({
      ok: false,
      status: 422,
      code: 'INVALID_SALT',
    });
    expect(await api.putRecoveryKey(payload)).toEqual({ ok: false, status: 500, code: undefined });
  });

  it('upgradeIdentityKeys posts with and without mfaCode', async () => {
    const { api, calls } = makeApi([
      LOGIN_OK,
      { status: 200, body: {} },
      { status: 200, body: {} },
    ]);
    await signInApi(api);

    await api.upgradeIdentityKeys({
      publicKey: 'PUB',
      wrappedPrivateKey: 'WPK', // pragma: allowlist secret
      keyDerivationSalt: 'SALT',
      currentPassword: 'old-pw', // pragma: allowlist secret
    });
    expect(calls[1].body).toEqual({
      public_key: 'PUB',
      wrapped_private_key: 'WPK', // pragma: allowlist secret
      key_derivation_salt: 'SALT',
      key_derivation_alg: 'argon2id',
      current_password: 'old-pw', // pragma: allowlist secret
    });

    await api.upgradeIdentityKeys({
      publicKey: 'PUB',
      wrappedPrivateKey: 'WPK', // pragma: allowlist secret
      keyDerivationSalt: 'SALT',
      currentPassword: 'old-pw', // pragma: allowlist secret
      mfaCode: '654321',
    });
    expect(calls[2].body).toEqual({
      public_key: 'PUB',
      wrapped_private_key: 'WPK', // pragma: allowlist secret
      key_derivation_salt: 'SALT',
      key_derivation_alg: 'argon2id',
      current_password: 'old-pw', // pragma: allowlist secret
      mfa_code: '654321',
    });
  });
});
