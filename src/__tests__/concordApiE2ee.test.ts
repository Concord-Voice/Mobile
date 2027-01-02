import { commitRecoveryKey } from '../e2ee/recoveryKeyCeremony';
import type { Attester } from '../ConcordAttest';
import {
  ConcordApi,
  type Fetch,
} from '../core/ConcordApi';
import { authText, keyFields, signInFields } from './support/signInFields';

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
  await api.login(signInFields('alice@example.test'));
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

  it('verifyRecoveryMfa returns full parsed verified payload', async () => {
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
    const res = await api.verifyRecoveryMfa('chal-1', 'totp', '123456');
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

  it.each(['password', 'account'] as const)(
    'sends the new credential with a recovery reset of the %s',
    async kind => {
      const { api, calls } = makeApi([{ status: 200, body: {} }]);
      const fields = { new_password: authText('A'), ...keyFields };
      if (kind === 'password') await api.recoveryResetPassword('rec-1', fields);
      else await api.recoveryResetAccount('rec-1', fields);
      expect(calls[0].url).toBe(`${BASE}/auth/recovery/reset-${kind}`);
      expect(calls[0].body).toEqual({
        recovery_token: 'rec-1',
        ...fields,
        ...(kind === 'account' && { acknowledge_data_loss: true }),
      });
    },
  );

  it('asks for the credential settings of a name and knows an old server', async () => {
    const { api, calls } = makeApi([
      { status: 200, body: { nonce: 'n' } },
      { status: 404, body: {} },
      { status: 429, body: {} },
    ]);
    expect(await api.credentialSettings({ identifier: 'alice' })).toEqual({
      nonce: 'n',
    });
    expect(calls[0].url).toBe(`${BASE}/auth/credential-settings`);
    expect(calls[0].body).toEqual({ identifier: 'alice' });
    expect(await api.credentialSettings({ email: 'a@example.test' })).toBeNull();
    await expect(
      api.credentialSettings({ email: 'a@example.test' }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('hands over an upgrade offer without a session, and any answer to it', async () => {
    const offer = { ticket: 't' };
    const { api, calls } = makeApi([
      { status: 200, body: { credential_upgrade: offer } },
      { status: 409, body: { code: 'key_enrollment_pending' } },
    ]);
    expect(await api.login(signInFields())).toEqual({ kind: 'upgrade', offer });
    expect(api.saved()).toBeNull();
    expect(await api.submitCredentialUpgrade({ ticket: 't' })).toMatchObject({
      status: 409,
      ok: false,
      data: { code: 'key_enrollment_pending' },
    });
    expect(calls[1].url).toBe(`${BASE}/auth/credential-upgrade`);
  });

  it.each([
    [200, { message: 'Recovery key stored' }, 'created'],
    [200, {}, 'failed'],
    [200, 'unrelated response', 'failed'],
    [204, {}, 'failed'],
    [403, { password_required: true }, 'kept'],
    [403, { mfa_required: true, methods: ['totp'] }, 'kept'],
    [403, { code: 'CLIENT_VERSION_TOO_OLD' }, 'failed'],
    [403, { delete_rate_limited: true, mfa_required: true }, 'failed'],
    [403, { error: 'Password required' }, 'failed'],
    [403, { password_required: 'true', mfa_required: 1 }, 'failed'],
    [403, { password_required: false }, 'failed'],
    [403, {}, 'failed'],
    [400, { mfa_required: true }, 'failed'],
    [429, { password_required: true }, 'failed'],
    [500, { message: 'Recovery key stored' }, 'failed'],
  ] as const)('classifies recovery-key status %i and body %j as %s', async (status, body, expected) => {
    const { api } = makeApi([LOGIN_OK, { status, body }]);
    await signInApi(api);
    const prepared = {
      recoveryKey: 'fixture',
      body: { recovery_wrapped_private_key: 'wpk', recovery_key_salt: 'spk' },
    };
    expect(await commitRecoveryKey(api, prepared)).toBe(expected);
  });
});
