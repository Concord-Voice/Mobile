import {
  decryptDeviceRecoveryApproval,
  deriveDeviceRecoverySession,
  encryptDeviceRecoveryApproval,
  generateDeviceRecoveryKeyPair,
  generateRecoveryKey,
  type KeyHandle,
  releaseKey,
  rewrapIdentityWithPassword,
  sha256Base64,
  unwrapKeysWithRecoveryKey,
  wrapKeysWithRecoveryKey,
} from '../ConcordCrypto';
import type { ConcordApi, RawApiResponse } from '../core/ConcordApi';
import {
  commitRecoveryKey,
  prepareRecoveryKeyCeremony,
  recoverAccountWithRecoveryKey,
} from '../e2ee/recoveryKeyCeremony';
import {
  canonicalRecoveryTranscript,
  captureRecoveryTokenContext,
  type DeviceRecoveryContext,
  type DeviceRecoveryView,
  listDeviceRecoveryRequests,
  RequesterDeviceRecoveryAttempt,
  ResponderDeviceRecoveryAttempt,
  validateDeviceRecoveryRequest,
  validateRecoveryOrigin,
  validateRecoveryPayload,
} from '../e2ee/trustedDeviceRecovery';

jest.mock('../ConcordCrypto', () => ({
  generateDeviceRecoveryKeyPair: jest.fn(async () => ({
    privateKeyHandle: '11111111-1111-4111-8111-111111111111',
    publicKeyBase64: 'B' + 'A'.repeat(129) + '==',
    nonceBase64: 'A'.repeat(43) + '=',
  })),
  deriveDeviceRecoverySession: jest.fn(async () => ({
    sessionKeyHandle: '22222222-2222-4222-8222-222222222222',
    transcriptHashBase64: 'B'.repeat(43) + '=',
    fingerprint: 'ABCD 1234 EF56 7890 1234 5678 9ABC DEF0',
  })),
  encryptDeviceRecoveryApproval: jest.fn(async () => 'B' + 'C'.repeat(43)),
  decryptDeviceRecoveryApproval: jest.fn(async () => ({
    privateKeyHandle: '33333333-3333-4333-8333-333333333333',
    publicKeySpkiBase64: 'spki-b64',
  })),
  sha256Base64: jest.fn(async () => 'A'.repeat(43) + '='),
  releaseKey: jest.fn(async () => {}),
  generateRecoveryKey: jest.fn(async () => '22222-33333-44444'),
  wrapKeysWithRecoveryKey: jest.fn(async () => ({
    wrappedPrivateKeyBase64: 'wpk',
    privateKeySaltBase64: 'psalt',
    wrappedPreferencesKeyBase64: 'wpref',
    preferencesKeySaltBase64: 'prefsalt',
  })),
  unwrapKeysWithRecoveryKey: jest.fn(async () => ({
    privateKeyHandle: '44444444-4444-4444-8444-444444444444',
    preferencesKeyHandle: '55555555-5555-4555-8555-555555555555',
    publicKeySpkiBase64: 'spki',
  })),
  rewrapIdentityWithPassword: jest.fn(async () => ({
    publicKeySpkiBase64: 'spki',
    wrappedPrivateKeyBase64: 'new-wpk',
    keyDerivationSalt: 'new-salt',
    keyDerivationAlg: 'argon2id',
    preferencesKeyHandle: '66666666-6666-4666-8666-666666666666',
  })),
}));

const PUB_X963 = 'B' + 'A'.repeat(129) + '==';
const B64_32 = 'A'.repeat(43) + '=';
const HASH_32 = 'B'.repeat(43) + '=';
const REQ_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const ID_HANDLE = '77777777-7777-4777-8777-777777777777' as KeyHandle;

function base64UrlEncode(input: string): string {
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < input.length; i += 3) {
    const a = input.charCodeAt(i);
    const b = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
    const c = i + 2 < input.length ? input.charCodeAt(i + 2) : 0;
    const triple = a * 65536 + b * 256 + c;
    out += alphabet[Math.floor(triple / 262144) % 64];
    out += alphabet[Math.floor(triple / 4096) % 64];
    out += i + 1 < input.length ? alphabet[Math.floor(triple / 64) % 64] : '';
    out += i + 2 < input.length ? alphabet[triple % 64] : '';
  }
  return out.replaceAll('+', '-').replaceAll('/', '_');
}

function makeJwt(): string {
  const json = JSON.stringify({
    user_id: USER_ID,
    jti: 'jti-123',
    exp: Math.floor(Date.now() / 1000) + 600,
  });
  return `hdr.${base64UrlEncode(json)}.sig`;
}

function makeBaseContext(): DeviceRecoveryContext {
  return {
    request_id: REQ_ID,
    protocol_version: 2,
    server_origin: 'https://chat.example.test',
    account_binding: B64_32,
    expires_at: Date.now() + 60_000,
    requester_nonce: B64_32,
    requester_public_key: PUB_X963,
    recovery_token_jti_hash: B64_32,
  };
}

function makeApi(
  rawImpl: (method: string, path: string, body?: unknown) => Promise<RawApiResponse>,
) {
  return {
    apiOrigin: 'https://chat.example.test',
    e2eeRawRequest: jest.fn(rawImpl),
    putRecoveryKey: jest.fn(async () => ({ ok: true, status: 200 })),
    recoveryResetPassword: jest.fn(async () => {}),
  } as unknown as ConcordApi;
}

describe('trustedDeviceRecovery & recoveryKeyCeremony', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('produces exact 13-element canonical transcript and validates request shapes', () => {
    const ctx = makeBaseContext();
    const transcript = canonicalRecoveryTranscript(ctx, {
      responder_public_key: PUB_X963,
      responder_nonce: B64_32,
    });
    const arr = JSON.parse(transcript) as unknown[];
    expect(arr).toHaveLength(13);
    expect(arr[0]).toBe('concord-trusted-device-recovery');
    expect(arr[1]).toBe(2);
    expect(arr[9]).toBe('requester');
    expect(arr[11]).toBe('responder');

    expect(() =>
      validateDeviceRecoveryRequest({ ...ctx, status: 'pending' }),
    ).not.toThrow();
    expect(() =>
      validateDeviceRecoveryRequest({
        ...ctx,
        status: 'pending',
        extra: true,
      }),
    ).toThrow();
    expect(() =>
      validateDeviceRecoveryRequest({
        ...ctx,
        requester_public_key: 'A'.repeat(128),
        status: 'pending',
      }),
    ).toThrow();
  });

  it('runs requester full flow with confirmMatch gate and handle transfer', async () => {
    const ctx = makeBaseContext();
    let pollStep = 0;
    const api = makeApi(async (method, path) => {
      if (method === 'POST' && path === '/auth/recovery/device-request') {
        return {
          status: 201,
          ok: true,
          retryAfter: null,
          data: { ...ctx, status: 'pending' },
        };
      }
      if (method === 'GET') {
        pollStep += 1;
        return {
          status: 200,
          ok: true,
          retryAfter: null,
          data:
            pollStep === 1
              ? {
                  ...ctx,
                  status: 'offered',
                  responder_public_key: PUB_X963,
                  responder_nonce: B64_32,
                  transcript_hash: HASH_32,
                }
              : {
                  ...ctx,
                  status: 'approved',
                  responder_public_key: PUB_X963,
                  responder_nonce: B64_32,
                  transcript_hash: HASH_32,
                  encrypted_payload: 'B' + 'C'.repeat(43),
                },
        };
      }
      return {
        status: 200,
        ok: true,
        retryAfter: null,
        data: { request_id: REQ_ID, protocol_version: 2, status: 'complete' },
      };
    });

    const views: DeviceRecoveryView[] = [];
    const req = new RequesterDeviceRecoveryAttempt(api, makeJwt(), v =>
      views.push(v),
    );
    await req.start();
    expect(views.at(-1)?.status).toBe('pending');
    expect(generateDeviceRecoveryKeyPair).toHaveBeenCalled();
    expect(sha256Base64).toHaveBeenCalled();

    await req.poll();
    expect(views.at(-1)?.status).toBe('offered');
    expect(views.at(-1)?.fingerprint).toContain('ABCD');
    expect(deriveDeviceRecoverySession).toHaveBeenCalledTimes(1);

    await req.poll();
    expect(views.at(-1)?.status).toBe('approved-locked');
    expect(decryptDeviceRecoveryApproval).not.toHaveBeenCalled();

    await req.confirmMatch();
    expect(decryptDeviceRecoveryApproval).toHaveBeenCalledTimes(1);
    expect(views.at(-1)?.status).toBe('complete');

    const transferred = req.takeRecoveredKeyHandle();
    expect(transferred).toBe('33333333-3333-4333-8333-333333333333');
    req.dispose();
    expect(releaseKey).toHaveBeenCalled();
  });

  it('lists and runs responder offer -> confirmMatch -> approve flow', async () => {
    const ctx = makeBaseContext();
    const api = makeApi(async (method) => {
      if (method === 'GET') {
        return {
          status: 200,
          ok: true,
          retryAfter: null,
          data: { requests: [{ ...ctx, status: 'pending' }] },
        };
      }
      return { status: 200, ok: true, retryAfter: null, data: {} };
    });

    const rows = await listDeviceRecoveryRequests(api, USER_ID);
    expect(rows).toHaveLength(1);

    const views: DeviceRecoveryView[] = [];
    const responder = new ResponderDeviceRecoveryAttempt(
      api,
      rows[0],
      ID_HANDLE,
      v => views.push(v),
    );
    await responder.start();
    expect(views.at(-1)?.status).toBe('offered');

    await expect(responder.approve()).rejects.toThrow('Confirm the fingerprint');
    responder.confirmMatch();
    await responder.approve();
    expect(encryptDeviceRecoveryApproval).toHaveBeenCalledTimes(1);
    expect(views.at(-1)?.status).toBe('submitted');
    responder.dispose();
  });

  it('prepares, commits, and recovers account via recoveryKeyCeremony', async () => {
    const api = makeApi(async () => ({
      status: 200,
      ok: true,
      retryAfter: null,
      data: {},
    }));
    const prepared = await prepareRecoveryKeyCeremony(
      ID_HANDLE,
      '88888888-8888-4888-8888-888888888888' as KeyHandle,
    );
    expect(generateRecoveryKey).toHaveBeenCalled();
    expect(wrapKeysWithRecoveryKey).toHaveBeenCalled();
    expect(prepared.body.recovery_wrapped_prefs_key).toBe('wpref');
    expect(await commitRecoveryKey(api, prepared)).toBe('created');

    await recoverAccountWithRecoveryKey(
      api,
      'rtok',
      {
        wrappedPrivateKey: 'wpk',
        keySalt: 'psalt',
        wrappedPrefsKey: 'wpref',
        prefsKeySalt: 'prefsalt',
      },
      prepared.recoveryKey,
      'new-strong-password',
    );
    expect(unwrapKeysWithRecoveryKey).toHaveBeenCalled();
    expect(rewrapIdentityWithPassword).toHaveBeenCalled();
    expect(api.recoveryResetPassword).toHaveBeenCalled();
    expect(releaseKey).toHaveBeenCalled();
  });

  it('rejects non-loopback HTTP, bad ports, malformed payloads, and invalid JWTs', async () => {
    expect(() => validateRecoveryOrigin('https://chat.example.test')).not.toThrow();
    expect(() => validateRecoveryOrigin('http://localhost:8080')).not.toThrow();
    expect(() => validateRecoveryOrigin('http://evil.example.test')).toThrow();
    expect(() => validateRecoveryOrigin('https://chat.example.test:99999')).toThrow();
    expect(() => validateRecoveryPayload('short')).toThrow();
    expect(() => validateRecoveryPayload('A'.repeat(11000))).toThrow();
    await expect(captureRecoveryTokenContext('not-a-jwt')).rejects.toThrow();
    expect(validateDeviceRecoveryRequest({
      request_id: REQ_ID,
      protocol_version: 2,
      status: 'expired',
      expires_at: Date.now() + 1000,
    }).status).toBe('expired');
  });

  it('handles responder reject, already-offered guard, and origin mismatch', async () => {
    const ctx = makeBaseContext();
    const api = makeApi(async () => ({
      status: 200,
      ok: true,
      retryAfter: null,
      data: {},
    }));
    const views: DeviceRecoveryView[] = [];
    const r1 = new ResponderDeviceRecoveryAttempt(
      api,
      { ...ctx, status: 'pending' },
      ID_HANDLE,
      v => views.push(v),
    );
    await r1.reject();
    expect(views.at(-1)?.status).toBe('rejected');

    const r2 = new ResponderDeviceRecoveryAttempt(
      api,
      {
        ...ctx,
        status: 'offered',
        responder_public_key: PUB_X963,
        responder_nonce: B64_32,
        transcript_hash: HASH_32,
      },
      ID_HANDLE,
      v => views.push(v),
    );
    await r2.start();
    expect(views.at(-1)?.status).toBe('error');

    const r3 = new ResponderDeviceRecoveryAttempt(
      api,
      { ...ctx, server_origin: 'https://other.example.test', status: 'pending' },
      ID_HANDLE,
      v => views.push(v),
    );
    await r3.start();
    expect(views.at(-1)?.status).toBe('error');
  });
});
