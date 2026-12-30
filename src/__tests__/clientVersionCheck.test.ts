/**
 * @format
 */
import { ConcordApi } from '../core/ConcordApi';
import { describeError } from '../state/session';

const BASE = 'https://chat.example.test';

function setup(
  config: { status: number; body: unknown },
  client: { platform: string; version: string } | null = {
    platform: 'ios',
    version: '0.1.2',
  },
) {
  const paths: string[] = [];
  const api = new ConcordApi(BASE, 'machine-1', (async (url: string) => {
    const path = url.slice(`${BASE}/api/v1`.length);
    paths.push(path);
    const { status, body } =
      path === '/client/config' ? config : { status: 401, body: {} };
    return {
      ok: status < 300,
      status,
      json: async () => body,
    };
  }) as unknown as typeof fetch);
  api.client = async () => client;
  return { api, paths };
}

const keys = {
  publicKey: 'pub',
  wrappedPrivateKey: 'wrapped', // pragma: allowlist secret
  keyDerivationSalt: 'salt',
};
const senders: Array<[string, (api: ConcordApi) => Promise<unknown>]> = [
  ['/auth/login', api => api.login('a@example.test', 'pw')],
  [
    '/auth/register',
    api =>
      api.register({
        ...keys,
        email: 'a@example.test',
        username: 'a',
        password: 'pw', // pragma: allowlist secret
        ageConfirmed: true,
        termsAccepted: true,
        privacyAccepted: true,
      }),
  ],
  [
    '/auth/recovery/reset-account',
    api =>
      api.recoveryResetAccount({
        ...keys,
        recoveryToken: 't',
        newPassword: 'pw', // pragma: allowlist secret
      }),
  ],
  [
    '/auth/recovery/reset-password',
    api =>
      api.recoveryResetPassword({
        ...keys,
        recoveryToken: 't',
        newPassword: 'pw', // pragma: allowlist secret
      }),
  ],
];

describe('version check before a password is sent', () => {
  it.each(senders)('%s sends nothing from an old app', async (path, send) => {
    const { api, paths } = setup({
      status: 200,
      body: { minVersion: '', minVersionIos: '0.1.10' },
    });
    const error = await send(api).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'CLIENT_VERSION_TOO_OLD' });
    expect(describeError(error)).toContain('Update it to continue');
    expect(paths).toEqual(['/client/config']);

    const current = setup({
      status: 200,
      body: { minVersion: '', minVersionIos: '0.1.2' },
    });
    await expect(send(current.api)).rejects.toMatchObject({ status: 401 });
    expect(current.paths).toEqual(['/client/config', path]);
  });

  it.each([
    ['a server that reports no mobile minimum', { minVersion: '9.0.0' }],
    ['an empty minimum', { minVersion: '', minVersionIos: '' }],
    [
      "the other platform's minimum",
      { minVersion: '', minVersionIos: '', minVersionAndroid: '9.0.0' },
    ],
    ['an older minimum', { minVersion: '', minVersionIos: '0.0.9' }],
  ])('continues with %s', async (_name, body) => {
    const { api, paths } = setup({ status: 200, body });
    await expect(api.login('a@example.test', 'pw')).rejects.toMatchObject({
      status: 401,
    });
    expect(paths).toContain('/auth/login');
  });

  it('continues when the app does not know its own version', async () => {
    const { api, paths } = setup(
      { status: 200, body: { minVersion: '', minVersionAndroid: '9.0.0' } },
      null,
    );
    await expect(api.login('a@example.test', 'pw')).rejects.toMatchObject({
      status: 401,
    });
    expect(paths).toContain('/auth/login');
  });

  it('uses the Android minimum on Android', async () => {
    const { api, paths } = setup(
      {
        status: 200,
        body: { minVersion: '', minVersionIos: '', minVersionAndroid: '1.0.0' },
      },
      { platform: 'android', version: '0.9.9' },
    );
    await expect(api.login('a@example.test', 'pw')).rejects.toMatchObject({
      code: 'CLIENT_VERSION_TOO_OLD',
    });
    expect(paths).toEqual(['/client/config']);
  });

  it.each([
    ['an error', 503, {}],
    ['a missing route', 404, {}],
    ['an unusable answer', 200, {}],
    ['a malformed minimum', 200, { minVersion: '', minVersionIos: 'v9.0.0' }],
  ])('sends nothing after %s', async (_name, status, body) => {
    const { api, paths } = setup({ status, body });
    await expect(api.login('a@example.test', 'pw')).rejects.toThrow();
    expect(paths).toEqual(['/client/config']);
  });
});
