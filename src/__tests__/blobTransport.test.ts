import type { ConcordApi, RawApiResponse } from '../core/ConcordApi';
import {
  BLOB_DOMAINS,
  fetchBlobRowForRotation,
  fetchEncryptedBlob,
  pushEncryptedBlob,
} from '../e2ee/blobTransport';
import type { E2EEService } from '../e2ee/e2eeService';

function makeApi(res: RawApiResponse) {
  return {
    e2eeRawRequest: jest.fn(async () => res),
  } as unknown as ConcordApi;
}

function makeE2ee(overrides?: Partial<E2EEService>) {
  return {
    isInitialized: true,
    hasPreferencesKey: true,
    encryptPreferences: jest.fn(async (v: unknown) => `enc:${JSON.stringify(v)}`),
    decryptPreferences: jest.fn(async (ct: string) => JSON.parse(ct.replace(/^enc:/, ''))),
    ...overrides,
  } as unknown as E2EEService;
}

describe('blobTransport', () => {
  it('maps all 5 Desktop blob domains', () => {
    expect(Object.keys(BLOB_DOMAINS).sort()).toEqual([
      'friend_organization',
      'link_preview_policy',
      'presence_override_preferences',
      'saved_gifs',
      'user_preferences',
    ]);
  });

  it('returns pushBootstrap: true only on explicit null row', async () => {
    const api = makeApi({
      status: 200,
      ok: true,
      retryAfter: null,
      data: { preferences: null },
    });
    const out = await fetchEncryptedBlob(api, makeE2ee(), 'user_preferences');
    expect(out).toEqual({ blob: null, pushBootstrap: true });
  });

  it('fails closed on undecryptable present row (pushBootstrap: false)', async () => {
    const api = makeApi({
      status: 200,
      ok: true,
      retryAfter: null,
      data: { saved_gifs: { encrypted_data: 'corrupt', version: 2 } },
    });
    const e2ee = makeE2ee({
      decryptPreferences: jest.fn(async () => {
        throw new Error('auth failed');
      }),
    });
    const out = await fetchEncryptedBlob(api, e2ee, 'saved_gifs');
    expect(out).toEqual({ blob: null, pushBootstrap: false });
  });

  it('decrypts present row across blob domains', async () => {
    const api = makeApi({
      status: 200,
      ok: true,
      retryAfter: null,
      data: {
        link_preview_policy: {
          encrypted_data: 'enc:{"enabled":true}',
          version: 4,
        },
      },
    });
    const out = await fetchEncryptedBlob<{ enabled: boolean }>(
      api,
      makeE2ee(),
      'link_preview_policy',
    );
    expect(out).toEqual({ blob: { enabled: true }, pushBootstrap: false });
  });

  it('fetchBlobRowForRotation distinguishes absent, present, undecryptable, and error', async () => {
    const e2ee = makeE2ee();
    expect(
      await fetchBlobRowForRotation(
        makeApi({ status: 200, ok: true, retryAfter: null, data: { preference: null } }),
        e2ee,
        'presence_override_preferences',
      ),
    ).toEqual({ kind: 'absent' });

    expect(
      await fetchBlobRowForRotation(
        makeApi({
          status: 200,
          ok: true,
          retryAfter: null,
          data: { preference: { encrypted_data: 'enc:{"x":1}', version: 3 } },
        }),
        e2ee,
        'presence_override_preferences',
      ),
    ).toEqual({ kind: 'present', version: 3, plaintext: { x: 1 } });

    const failE2ee = makeE2ee({
      decryptPreferences: jest.fn(async () => {
        throw new Error('bad key');
      }),
    });
    expect(
      await fetchBlobRowForRotation(
        makeApi({
          status: 200,
          ok: true,
          retryAfter: null,
          data: { friend_organization: { encrypted_data: 'enc:bad', version: 5 } },
        }),
        failE2ee,
        'friend_organization',
      ),
    ).toEqual({ kind: 'undecryptable', version: 5 });

    expect(
      await fetchBlobRowForRotation(
        makeApi({ status: 500, ok: false, retryAfter: null, data: {} }),
        e2ee,
        'friend_organization',
      ),
    ).toEqual({ kind: 'error' });
  });

  it('pushEncryptedBlob re-checks isCurrent after encrypt before PUT', async () => {
    const api = makeApi({ status: 200, ok: true, retryAfter: null, data: {} });
    let current = true;
    const e2ee = makeE2ee({
      encryptPreferences: jest.fn(async () => {
        current = false;
        return 'enc:stale';
      }),
    });
    await pushEncryptedBlob(api, e2ee, 'user_preferences', { a: 1 }, {
      isCurrent: () => current,
    });
    expect(api.e2eeRawRequest).not.toHaveBeenCalled();

    await pushEncryptedBlob(api, makeE2ee(), 'user_preferences', { a: 1 });
    expect(api.e2eeRawRequest).toHaveBeenCalledWith(
      'PUT',
      '/users/me/preferences',
      { encrypted_data: 'enc:{"a":1}' },
      { signal: undefined },
    );
  });
});
