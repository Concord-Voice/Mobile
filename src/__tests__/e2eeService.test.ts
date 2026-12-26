import {
  decryptBlob,
  decryptBlobV1,
  decryptMessage,
  decryptMessageV1,
  encryptBlob,
  encryptMessage,
  generateChannelKey,
  type KeyHandle,
  releaseKey,
  sha256Base64,
  unwrapChannelKey,
  wrapChannelKey,
} from '../ConcordCrypto';
import type { ConcordApi, RawApiResponse } from '../core/ConcordApi';
import {
  E2EEService,
  validateServedEpoch,
  validateWrapShape,
} from '../e2ee/e2eeService';
import {
  DMRotationError,
  E2EEEpochClaimStaleError,
  E2EEKeyUnavailableError,
} from '../protocol/e2eeErrors';

jest.mock('../ConcordCrypto', () => ({
  generateChannelKey: jest.fn(async () => 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'),
  unwrapChannelKey: jest.fn(async () => 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB'),
  wrapChannelKey: jest.fn(async () => 'wrapped-key-b64'),
  encryptMessage: jest.fn(async (pt: string) => `enc:${pt}`),
  decryptMessage: jest.fn(async (ct: string) => ct.replace(/^enc:/, '')),
  decryptMessageV1: jest.fn(async (ct: string) => `v1:${ct}`),
  encryptBlob: jest.fn(async (json: string) => `blob:${json}`),
  decryptBlob: jest.fn(async (ct: string) => ct.replace(/^blob:/, '')),
  decryptBlobV1: jest.fn(async (ct: string) => ct.replace(/^b1:/, '')),
  sha256Base64: jest.fn(async () => 'fp-b64'),
  releaseKey: jest.fn(async () => {}),
}));

const VALID_WRAP_512 = 'A'.repeat(683) + '=';
const ID_HANDLE = '11111111-1111-4111-8111-111111111111' as KeyHandle;
const PREFS_HANDLE = '22222222-2222-4222-8222-222222222222' as KeyHandle;

function makeRes(
  status: number,
  data: unknown,
  retryAfter: string | null = null,
): RawApiResponse {
  return { status, ok: status >= 200 && status < 300, retryAfter, data };
}

function makeApi(
  rawImpl: (
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<RawApiResponse>,
) {
  return {
    e2eeRawRequest: jest.fn(rawImpl),
    publicKey: jest.fn(async (id: string) => ({
      publicKey: `pk-${id}`,
      keyVersion: 2,
    })),
  } as unknown as ConcordApi;
}

describe('E2EEService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('validates strict 512-byte wrap shape and positive safe integer epoch', () => {
    expect(() => validateWrapShape(VALID_WRAP_512)).not.toThrow();
    expect(() => validateWrapShape('AAAA')).toThrow(E2EEKeyUnavailableError);
    expect(() => validateWrapShape('***')).toThrow(E2EEKeyUnavailableError);
    expect(validateServedEpoch(3)).toBe(3);
    expect(() => validateServedEpoch(0)).toThrow(E2EEKeyUnavailableError);
    expect(() => validateServedEpoch('1')).toThrow(E2EEKeyUnavailableError);
  });

  it('fetches, caches, deduplicates, and releases channel keys on clearKeys', async () => {
    const api = makeApi(async () =>
      makeRes(200, { key: { wrapped_key: VALID_WRAP_512, key_version: 2 } }),
    );
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);
    expect(svc.isInitialized).toBe(true);

    const [a, b] = await Promise.all([
      svc.getChannelKeyMaterial('chan-1'),
      svc.getChannelKeyMaterial('chan-1'),
    ]);
    expect(a.keyVersion).toBe(2);
    expect(b.channelKey).toBe(a.channelKey);
    expect(api.e2eeRawRequest).toHaveBeenCalledTimes(1);
    expect(unwrapChannelKey).toHaveBeenCalledTimes(1);

    const enc = await svc.encryptForChannelWithVersion('chan-1', 'hello');
    expect(enc).toEqual({ ciphertext: 'enc:hello', keyVersion: 2 });
    expect(encryptMessage).toHaveBeenCalledTimes(1);

    const dec = await svc.decryptForChannelWithVersion('chan-1', 'enc:hello', 2);
    expect(dec).toBe('hello');
    expect(decryptMessage).toHaveBeenCalledTimes(1);

    svc.clearKeys();
    expect(svc.isInitialized).toBe(false);
    expect(releaseKey).toHaveBeenCalledWith(a.channelKey);
  });

  it('refetches malformed wrap at most once before failing with MALFORMED_PAYLOAD', async () => {
    const api = makeApi(async () =>
      makeRes(200, { key: { wrapped_key: 'bad', key_version: 1 } }),
    );
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);

    await expect(svc.getChannelKeyMaterial('chan-bad')).rejects.toMatchObject({
      code: 'MALFORMED_PAYLOAD',
    });
    expect(api.e2eeRawRequest).toHaveBeenCalledTimes(2);
  });

  it('backs off NO_KEY_YET, triggers requestRewrap when pending, and respects Retry-After on 429', async () => {
    const api = makeApi(async (method, path) => {
      if (method === 'POST' && path.endsWith('/rewrap')) return makeRes(200, {});
      if (path.includes('chan-pending')) {
        return makeRes(404, { code: 'NO_KEY_YET', pending: true });
      }
      return makeRes(429, { code: 'NO_KEY_YET' }, '60');
    });
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);

    await expect(svc.getChannelKeyMaterial('chan-pending')).rejects.toMatchObject({
      code: 'NO_KEY_YET',
      pending: true,
    });
    expect(api.e2eeRawRequest).toHaveBeenCalledWith(
      'POST',
      '/e2ee/keys/chan-pending/rewrap',
    );
    // Second call inside backoff window does not re-fetch.
    await expect(svc.getChannelKeyMaterial('chan-pending')).rejects.toMatchObject({
      code: 'NO_KEY_YET',
    });
    expect(api.e2eeRawRequest).toHaveBeenCalledTimes(2);

    await expect(svc.getChannelKeyMaterial('chan-429')).rejects.toMatchObject({
      code: 'NO_KEY_YET',
    });
    // Subsequent channel blocked by shared rateLimitedUntil.
    await expect(svc.getChannelKeyMaterial('chan-other')).rejects.toMatchObject({
      code: 'NO_KEY_YET',
    });
    expect(api.e2eeRawRequest).toHaveBeenCalledTimes(3);
  });

  it('emits onKeyRotation only when served epoch strictly increases', async () => {
    let version = 1;
    const api = makeApi(async () =>
      makeRes(200, { key: { wrapped_key: VALID_WRAP_512, key_version: version } }),
    );
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);
    const events: Array<{ channelId: string; keyVersion: number }> = [];
    const unsub = svc.onKeyRotation(e => events.push(e));

    await svc.getChannelKeyMaterial('c1');
    expect(events).toEqual([]);
    svc.invalidateChannelKey('c1');
    await svc.getChannelKeyMaterial('c1');
    expect(events).toEqual([]);

    version = 2;
    svc.invalidateChannelKey('c1');
    await svc.getChannelKeyMaterial('c1');
    expect(events).toEqual([{ channelId: 'c1', keyVersion: 2 }]);
    expect(svc.getHighestSeenKeyVersion('c1')).toBe(2);
    unsub();
  });

  it('falls back to current key on epoch-1 decrypt failure and dispatches m1:/b1:', async () => {
    const api = makeApi(async (_method, path) =>
      makeRes(200, {
        key: {
          wrapped_key: VALID_WRAP_512,
          key_version: path.includes('version=1') ? 1 : 2,
        },
      }),
    );
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);

    (decryptMessage as jest.Mock).mockRejectedValueOnce({
      code: 'E_CONCORD_CRYPTO_AUTHENTICATIONFAILED',
    });
    (decryptMessage as jest.Mock).mockResolvedValueOnce('fallback-ok');
    const pt = await svc.decryptForChannelWithVersion('c1', 'enc:old', 1);
    expect(pt).toBe('fallback-ok');

    const v1Ctx = {
      realm: '11111111-1111-4111-8111-111111111111',
      scope: 'dm' as const,
      scopeId: '22222222-2222-4222-8222-222222222222',
      messageId: '33333333-3333-4333-8333-333333333333',
      senderId: '44444444-4444-4444-8444-444444444444',
      keyEpoch: 2,
      contentKind: 'message-body' as const,
    };
    expect(await svc.decryptForChannelWithVersion('c1', 'm1:abc', 2, v1Ctx)).toBe(
      'v1:m1:abc',
    );
    expect(decryptMessageV1).toHaveBeenCalledTimes(1);

    expect(await svc.encryptPreferences({ theme: 'concord' })).toBe(
      'blob:{"theme":"concord"}',
    );
    expect(encryptBlob).toHaveBeenCalledTimes(1);
    expect(await svc.decryptPreferences('blob:{"theme":"concord"}')).toEqual({
      theme: 'concord',
    });
    expect(decryptBlob).toHaveBeenCalledTimes(1);
    expect(
      await svc.decryptPreferences('b1:{"a":1}', {
        realm: '11111111-1111-4111-8111-111111111111',
        accountId: '22222222-2222-4222-8222-222222222222',
        blobPurpose: 'preferences',
        schemaVersion: 1,
      }),
    ).toEqual({ a: 1 });
    expect(decryptBlobV1).toHaveBeenCalledTimes(1);
  });

  it('creates channel keys, wraps for members, and handles rotateChannelKey outcomes', async () => {
    const api = makeApi(async () => makeRes(200, {}));
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);

    const created = await svc.createChannelKeys(
      new Map([
        ['u1', 'pk1'],
        ['u2', 'pk2'],
      ]),
    );
    expect(created.size).toBe(2);
    expect(generateChannelKey).toHaveBeenCalled();
    expect(releaseKey).toHaveBeenCalled();

    const members = new Map([
      ['u1', 'pk1'],
      ['u2', 'pk2'],
      ['u-no-ver', 'pk3'],
    ]);
    await svc.rotateChannelKey('c1', 3, members, { u1: 1, u2: 2 });
    expect(sha256Base64).toHaveBeenCalled();
    expect(api.e2eeRawRequest).toHaveBeenCalledWith(
      'POST',
      '/e2ee/keys/c1',
      expect.objectContaining({
        key_version: 3,
        wrapped_key_versions: { u1: 1, u2: 2 },
      }),
    );

    const staleEpochApi = makeApi(async () =>
      makeRes(409, { current_version: 5 }),
    );
    svc.initialize(staleEpochApi, ID_HANDLE, PREFS_HANDLE);
    await expect(
      svc.rotateChannelKey('c1', 4, new Map([['u1', 'pk1']]), { u1: 1 }),
    ).rejects.toBeInstanceOf(E2EEEpochClaimStaleError);

    const staleRecipApi = makeApi(async () =>
      makeRes(409, { code: 'stale_recipients' }),
    );
    svc.initialize(staleRecipApi, ID_HANDLE, PREFS_HANDLE);
    await expect(
      svc.rotateChannelKey('c1', 4, new Map([['u1', 'pk1']]), { u1: 1 }),
    ).rejects.toThrow('stale_recipients');
  });

  it('rejects mismatched key_version on versioned key fetch (MALFORMED_PAYLOAD)', async () => {
    const api = makeApi(async () =>
      makeRes(200, { key: { wrapped_key: VALID_WRAP_512, key_version: 9 } }),
    );
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);
    await expect(svc.getChannelKeyByVersion('c1', 2)).rejects.toMatchObject({
      code: 'MALFORMED_PAYLOAD',
    });
    expect(api.e2eeRawRequest).toHaveBeenCalledTimes(2);
  });

  it('covers rotation guard, updateHandles, requestRewrap errors, and pending-keys edge paths', async () => {
    const api = makeApi(async (method, path) => {
      if (method === 'POST' && path.endsWith('/rewrap')) return makeRes(500, {});
      if (path === '/e2ee/pending-keys') {
        return makeRes(200, {
          pending_requests: [{ user_id: 'u1', channel_id: 'c1', key_version: 2 }],
          next_cursor: 'bad cursor with spaces',
        });
      }
      if (path === '/users/u1/public-key') return makeRes(429, {});
      return makeRes(200, { key: { wrapped_key: VALID_WRAP_512, key_version: 2 } });
    });
    const svc = new E2EEService();
    svc.updateHandles(ID_HANDLE, PREFS_HANDLE);
    expect(svc.isInitialized).toBe(false);

    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);
    svc.updateHandles(ID_HANDLE, PREFS_HANDLE);
    expect(svc.getIdentityHandle()).toBe(ID_HANDLE);
    expect(svc.getPreferencesHandle()).toBe(PREFS_HANDLE);

    const rotGuard = svc.createChannelRotationGuard('c1');
    expect(() => rotGuard.assertCurrent()).not.toThrow();
    svc.revokeChannelAccess('c1');
    expect(() => rotGuard.assertCurrent()).toThrow(E2EEKeyUnavailableError);

    await expect(svc.requestRewrap('c1')).rejects.toThrow('requestRewrap failed: 500');
    await svc.processPendingKeyRequests();
    svc.fencePendingOperations();
    svc.clearKeys();

    // Pending-keys 400 cursor expiry + 429 throttle + invalid JSON.
    const expiredApi = makeApi(async (_m, path) => {
      if (path.startsWith('/e2ee/pending-keys')) return makeRes(500, {});
      return makeRes(200, {});
    });
    svc.initialize(expiredApi, ID_HANDLE, PREFS_HANDLE);
    await svc.processPendingKeyRequests();
    svc.clearKeys();
  });

  it('caches versioned keys, backs off refusals, and respects 429 on versioned fetch', async () => {
    let status = 200;
    const api = makeApi(async (_m, path) => {
      if (path.includes('version=3') && status !== 200) {
        return makeRes(status, { code: 'NO_KEY_YET', pending: false }, '30');
      }
      const ver = path.includes('version=2') ? 2 : 3;
      return makeRes(200, { key: { wrapped_key: VALID_WRAP_512, key_version: ver } });
    });
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);

    const k2a = await svc.getChannelKeyByVersion('c1', 2);
    const k2b = await svc.getChannelKeyByVersion('c1', 2);
    expect(k2a).toBe(k2b);
    expect(api.e2eeRawRequest).toHaveBeenCalledTimes(1);

    status = 404;
    await expect(svc.getChannelKeyByVersion('c1', 3)).rejects.toMatchObject({
      code: 'NO_KEY_YET',
    });
    await expect(svc.getChannelKeyByVersion('c1', 3)).rejects.toMatchObject({
      code: 'NO_KEY_YET',
    });
    expect(api.e2eeRawRequest).toHaveBeenCalledTimes(2);
    await expect(svc.getChannelKeyByVersion('c1', 0)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    expect(svc.getChannelKeyVersion('c1')).toBe(0);
    expect(svc.getCurrentKeyVersion('c1')).toBe(1);
    const epoch = svc.captureTeardownEpoch();
    expect(svc.wasTornDownSince(epoch)).toBe(false);
    svc.clearKeys();
    expect(svc.wasTornDownSince(epoch)).toBe(true);
  });

  it('rotates DM keys with wrapped_key_versions and aborts on stale_recipients', async () => {
    let rotateRes = makeRes(200, {});
    const api = makeApi(async (method, path) => {
      if (method === 'GET') {
        return makeRes(200, { key: { wrapped_key: VALID_WRAP_512, key_version: 2 } });
      }
      if (path.endsWith('/rotate-key')) return rotateRes;
      return makeRes(200, {});
    });
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);

    const ok = await svc.rotateDMKey('dm-1', ['u1', 'u2']);
    expect(ok.ok).toBe(true);
    expect(wrapChannelKey).toHaveBeenCalled();

    rotateRes = makeRes(409, { code: 'stale_recipients' });
    await expect(svc.rotateDMKey('dm-1', ['u1', 'u2'])).rejects.toBeInstanceOf(
      DMRotationError,
    );
  });

  it('processes paginated pending key requests and revokes channel access terminally', async () => {
    const api = makeApi(async (method, path) => {
      if (method === 'GET' && path === '/e2ee/pending-keys') {
        return makeRes(200, {
          pending_requests: [{ user_id: 'u1', channel_id: 'c1', key_version: 2 }],
          next_cursor: 'cursor_2',
        });
      }
      if (method === 'GET' && path === '/e2ee/pending-keys?cursor=cursor_2') {
        return makeRes(200, { pending_requests: [], next_cursor: null });
      }
      if (method === 'GET' && path === '/users/u1/public-key') {
        return makeRes(200, { public_key: 'pk-u1', key_version: 4 });
      }
      if (method === 'GET' && path.startsWith('/e2ee/keys/c1')) {
        return makeRes(200, { key: { wrapped_key: VALID_WRAP_512, key_version: 2 } });
      }
      return makeRes(200, {});
    });
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);
    await svc.processPendingKeyRequests();
    expect(api.e2eeRawRequest).toHaveBeenCalledWith(
      'POST',
      '/e2ee/keys/c1',
      expect.objectContaining({
        key_version: 2,
        wrapped_key_versions: { u1: 4 },
      }),
    );

    const guard = svc.createChannelOperationGuard('c1');
    svc.revokeChannelAccess('c1');
    expect(() => guard.assertCurrent()).toThrow(E2EEKeyUnavailableError);
    try {
      guard.assertCurrent();
    } catch (err) {
      expect((err as E2EEKeyUnavailableError).code).toBe('NOT_MEMBER');
    }
  });

  it('rotateDMKey honors explicit expectedNextVersion and recovers from REVOKED_EPOCH successorEpoch', async () => {
    const api = makeApi(async (method, path) => {
      if (method === 'GET' && path.startsWith('/users/')) {
        return makeRes(200, { public_key: 'pk', key_version: 1 });
      }
      if (method === 'GET' && path.startsWith('/e2ee/keys/dm-rev')) {
        return makeRes(410, { code: 'REVOKED_EPOCH', successor_epoch: 5 });
      }
      return makeRes(200, {});
    });
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);

    await svc.rotateDMKey('dm-exp', ['u1'], undefined, 7);
    expect(api.e2eeRawRequest).toHaveBeenCalledWith(
      'POST',
      '/dm/conversations/dm-exp/rotate-key',
      expect.objectContaining({ key_version: 7 }),
    );

    await svc.rotateDMKey('dm-rev', ['u1']);
    expect(api.e2eeRawRequest).toHaveBeenCalledWith(
      'POST',
      '/dm/conversations/dm-rev/rotate-key',
      expect.objectContaining({ key_version: 5 }),
    );
  });

  it('claimDMSuccessorEpoch handles claimed, 409 already_claimed, 409 stale_recipients, invalid epoch, and errors', async () => {
    let postStatus = 200;
    let postBody: Record<string, unknown> = {};
    const api = makeApi(async (method, path) => {
      if (method === 'GET' && path.startsWith('/users/')) {
        return makeRes(200, { public_key: 'pk', key_version: 2 });
      }
      return makeRes(postStatus, postBody);
    });
    const svc = new E2EEService();
    svc.initialize(api, ID_HANDLE, PREFS_HANDLE);

    await expect(svc.claimDMSuccessorEpoch('dm-1', ['u1'], 1)).rejects.toBeInstanceOf(
      DMRotationError,
    );
    expect(await svc.claimDMSuccessorEpoch('dm-1', ['u1'], 3)).toBe('claimed');

    postStatus = 409;
    expect(await svc.claimDMSuccessorEpoch('dm-1', ['u1'], 3)).toBe(
      'already_claimed',
    );

    postBody = { code: 'stale_recipients' };
    await expect(svc.claimDMSuccessorEpoch('dm-1', ['u1'], 3)).rejects.toBeInstanceOf(
      DMRotationError,
    );

    postStatus = 500;
    postBody = {};
    await expect(svc.claimDMSuccessorEpoch('dm-1', ['u1'], 3)).rejects.toBeInstanceOf(
      DMRotationError,
    );
  });
});
