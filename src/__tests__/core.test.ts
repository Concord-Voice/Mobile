import {
  ApiError,
  ConcordApi,
  checkBaseUrl,
  clientVersion,
} from '../core/ConcordApi';
import { DmSocket, type SocketLike } from '../core/DmSocket';
import { MOBILE_ORIGIN, createSocket } from '../core/socket';
import {
  WsRateLimitedError,
  WsReconnectCooldownError,
  WsReconnectGate,
} from '../core/wsEventBudget';
import { authText, keyFields, signInFields } from './support/signInFields';
import { describeError } from '../state/session';

const ME = 'user-mobile';
const PEER = 'user-peer';
const CONV = 'conv-1';
const CAPACITY_CONV = '00000000-0000-4000-8000-000000000001';
const OTHER_CONV = '11111111-1111-4111-8111-111111111111';
const MACHINE = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';

type Route = (body: Record<string, unknown> | undefined) => [number, unknown];

function fakeFetch(routes: Record<string, Route>) {
  const calls: Array<{
    key: string;
    headers: Record<string, string>;
    credentials?: string;
    body?: Record<string, unknown>;
  }> = [];
  const impl = jest.fn(
    async (
      url: string,
      init: {
        method: string;
        headers: Record<string, string>;
        credentials?: string;
        body?: string;
      },
    ) => {
      const path = url.replace(/^https?:\/\/[^/]+\/api\/v1/, '');
      const key = `${init.method} ${path}`;
      const body = init.body
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
      calls.push({
        key,
        headers: init.headers,
        credentials: init.credentials,
        body,
      });
      const route =
        key === 'GET /client/config'
          ? () => [200, { minVersion: '' }] as [number, unknown]
          : routes[key];
      const [status, json] = route ? route(body) : [404, { code: 'not_found' }];
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: new Headers(),
        json: async () => json,
      } as Response;
    },
  );
  return { impl: impl as unknown as typeof fetch, calls };
}

class FakeSocket implements SocketLike {
  sent: Array<{ type: string; data: Record<string, unknown> }> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event?: { code?: unknown; reason?: unknown }) => void) | null =
    null;
  closed = false;
  constructor(
    private readonly respond: (
      frame: { type: string; data: Record<string, unknown> },
      socket: FakeSocket,
    ) => void,
    autoOpen = true,
  ) {
    if (autoOpen) setTimeout(() => this.onopen?.(), 0);
  }
  send(raw: string) {
    // Like a real WebSocket, sending on a closed socket throws.
    if (this.closed) throw new Error('Socket is not open');
    const frame = JSON.parse(raw);
    this.sent.push(frame);
    setTimeout(() => this.respond(frame, this), 0);
  }
  emit(type: string, data: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify({ type, data }) });
  }
  close() {
    this.closed = true;
  }
}

describe('ConcordApi', () => {
  const MFA_SETUP_BODY = {
    error: 'MFA setup is required before using this account',
    error_code: 'mfa_setup_required',
  };

  // Signs in, then has the server refuse a protected route with a 403 body.
  async function refusal(
    route: string,
    body: unknown,
    read: (api: ConcordApi) => Promise<unknown>,
    extraRoutes: Parameters<typeof fakeFetch>[0] = {},
  ) {
    const { impl, calls } = fakeFetch({
      'POST /auth/login': () => [
        200,
        {
          access_token: 'a1',
          refresh_token: 'r1',
          session_id: 's1',
          user: { id: ME },
          e2ee_keys: {
            wrapped_private_key: 'V1JBUA==', // pragma: allowlist secret
            key_derivation_salt: 'U0FMVA==',
            key_derivation_alg: 'argon2id',
          },
        },
      ],
      [route]: () => [403, body],
      ...extraRoutes,
    });
    const api = new ConcordApi('https://api.example.test', MACHINE, impl);
    await api.login(signInFields('m@example.test'));
    const error = await read(api).catch(e => e);
    expect(calls.map(c => c.key)).toContain(route);
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }

  it.each([
    [
      'DM conversations',
      'GET /dm/conversations',
      (api: ConcordApi) => api.listDmConversations(),
    ],
    ['servers', 'GET /servers', (api: ConcordApi) => api.listServers()],
  ])(
    'tells an account without MFA how to enrol when listing %s is refused',
    async (_name, route, read) => {
      expect(describeError(await refusal(route, MFA_SETUP_BODY, read))).toBe(
        'This server requires two-step verification. Set up an authenticator app in the Concord Voice desktop app, then log out here and log in again.',
      );
    },
  );

  // Setting up MFA on another device locks sessions that are older than it.
  it.each([
    [
      'asks for a new login when the session is older than MFA',
      'mfa_upgrade_required',
      'mfa_upgrade_required',
      'Two-step verification is now on for this account. Log out here and log in again.',
    ],
    [
      'control: never shows other server text from `error`',
      'Server says hello',
      undefined,
      'This server does not accept this app yet.',
    ],
  ])('%s', async (_name, serverError, code, text) => {
    const error = await refusal(
      'POST /auth/refresh',
      { error: serverError, message: 'Please verify your identity.' },
      api => api.listServers(),
      { 'GET /servers': () => [401, { error: 'expired' }] },
    );
    expect(error.code).toBe(code);
    expect(describeError(error)).toBe(text);
  });

  // Negative controls: these pass before and after the fix.
  it.each([
    [
      'keeps `code` when the body also has `error_code`',
      { code: 'CLIENT_VERSION_TOO_OLD', error_code: 'mfa_setup_required' },
      'CLIENT_VERSION_TOO_OLD',
    ],
    [
      'ignores a non-string `error_code`',
      { error_code: ['mfa_setup_required'] },
      undefined,
    ],
  ])('control: %s', async (_name, body, code) => {
    const error = await refusal('GET /servers', body, api => api.listServers());
    expect(error.code).toBe(code);
  });

  it('signs up, logs in and distributes a DM key with recipient versions', async () => {
    const { impl, calls } = fakeFetch({
      'POST /auth/register': () => [201, { pending_id: 'pending-1' }],
      'POST /auth/register/confirm': () => [
        200,
        {
          access_token: 'a1',
          refresh_token: 'r1',
          session_id: 's1',
          user: { id: ME },
        },
      ],
      'POST /auth/login': () => [
        200,
        {
          access_token: 'a2',
          refresh_token: 'r2',
          session_id: 's2',
          user: { id: ME },
          e2ee_keys: {
            wrapped_private_key: 'V1JBUA==', // pragma: allowlist secret
            key_derivation_salt: 'U0FMVA==',
            key_derivation_alg: 'argon2id',
          },
        },
      ],
      'GET /users/search?q=peer': () => [
        200,
        { users: [{ id: PEER, username: 'peer' }] },
      ],
      'POST /dm/conversations': () => [201, { conversation: { id: CONV } }],
      'GET /users/user-peer/public-key': () => [
        200,
        { public_key: 'UEs=', key_version: 3 },
      ],
      'POST /e2ee/keys/conv-1': () => [200, {}],
      'GET /dm/conversations/conv-1/messages': () => [
        200,
        { messages: [{ id: 'm1' }] },
      ],
      'POST /auth/ws-ticket': () => [200, { ticket: 'tkt' }],
    });
    const api = new ConcordApi('https://api.example.test', MACHINE, impl);
    const pending = await api.register({
      email: 'm@example.test',
      username: 'mobile',
      auth: authText('A'),
      pendingAuth: authText('B'),
      publicKey: 'UEs=',
      keyFields,
      ageConfirmed: true,
      termsAccepted: true,
      privacyAccepted: true,
    });
    expect(calls.find(c => c.key === 'POST /auth/register')?.body).toEqual({
      email: 'm@example.test',
      username: 'mobile',
      password: authText('A'),
      pending_auth: authText('B'),
      age_confirmation: true,
      terms_accepted: true,
      privacy_accepted: true,
      public_key: 'UEs=',
      ...keyFields,
    });
    await api.confirm(pending, '123456');
    expect(api.userId).toBe(ME);
    expect(await api.login(signInFields('m@example.test'))).toEqual({
      kind: 'signed_in',
      keys: {
        wrappedPrivateKey: 'V1JBUA==', // pragma: allowlist secret
        keyDerivationSalt: 'U0FMVA==',
        keyDerivationAlg: 'argon2id',
        names: [ME],
      },
    });
    expect(calls.find(c => c.key === 'POST /auth/login')?.body).toEqual({
      ...signInFields('m@example.test'),
      remember_me: true,
    });
    const peer = await api.findUserId('peer');
    const conv = await api.openDm(peer);
    expect(await api.publicKey(peer)).toEqual({
      publicKey: 'UEs=',
      keyVersion: 3,
    });
    await api.distributeDmKey(conv, { [peer]: 'd3JhcA==' }, { [peer]: 3 });
    expect(await api.dmMessages(conv)).toEqual([{ id: 'm1' }]);
    expect(await api.wsTicket()).toBe('tkt');

    expect(calls.find(c => c.key === 'POST /e2ee/keys/conv-1')?.body).toEqual({
      wrapped_keys: { [PEER]: 'd3JhcA==' },
      wrapped_key_versions: { [PEER]: 3 },
    });
    const discovery = calls.filter(c => c.key === 'GET /server/capabilities');
    expect(discovery).toHaveLength(1);
    expect(discovery[0].headers.Authorization).toBeUndefined();
    expect(discovery[0].headers['X-Machine-Id']).toBeUndefined();
    for (const call of calls.filter(
      c => c.key !== 'GET /server/capabilities',
    )) {
      expect(call.headers['X-Machine-Id']).toBe(MACHINE);
    }
    expect(calls.every(c => c.credentials === 'omit')).toBe(true);
    expect(
      calls.find(c => c.key === 'POST /auth/ws-ticket')?.headers.Authorization,
    ).toBe('Bearer a2');
  });

  it('does not send a registration request without all explicit acknowledgments', async () => {
    const fetchMock = jest.fn();
    const api = new ConcordApi('https://api.example.test', MACHINE, fetchMock);

    await expect(
      api.register({
        email: 'm@example.test',
        username: 'mobile',
        auth: authText('A'),
        pendingAuth: authText('B'),
        publicKey: 'UEs=',
        keyFields,
        ageConfirmed: true,
        termsAccepted: false,
        privacyAccepted: true,
      }),
    ).rejects.toThrow('Registration requires age and policy confirmation.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('completes an MFA login with an emailed code', async () => {
    const { impl, calls } = fakeFetch({
      'POST /auth/login': () => [
        200,
        {
          mfa_required: true,
          mfa_challenge_token: 'chal',
          methods: ['totp', 'email', 7],
        },
      ],
      'POST /auth/mfa/email/send': () => [200, {}],
      'POST /auth/mfa/verify': body =>
        body?.code === '424242'
          ? [
              200,
              {
                access_token: 'a1',
                refresh_token: 'r1',
                session_id: 's1',
                user: { id: ME },
                e2ee_keys: {
                  wrapped_private_key: 'V1JBUA==', // pragma: allowlist secret
                  key_derivation_salt: 'U0FMVA==',
                  key_derivation_alg: 'argon2id',
                },
              },
            ]
          : [401, { code: 'invalid_code' }],
    });
    const api = new ConcordApi('https://api.example.test', MACHINE, impl);
    expect(await api.login(signInFields())).toEqual({
      kind: 'mfa',
      challengeToken: 'chal',
      methods: ['totp', 'email'],
    });
    expect(() => api.userId).toThrow('Not signed in');
    await api.sendMfaEmail('chal');
    await expect(
      api.verifyMfa('chal', 'email', '000000'),
    ).rejects.toMatchObject({ status: 401 });
    expect(await api.verifyMfa('chal', 'email', '424242')).toMatchObject({
      kind: 'signed_in',
      keys: { keyDerivationAlg: 'argon2id' },
    });
    expect(api.userId).toBe(ME);
    expect(calls.find(c => c.key === 'POST /auth/mfa/verify')?.body).toEqual({
      mfa_challenge_token: 'chal',
      method: 'email',
      code: '000000',
    });
  });

  it('refuses an invalid key version', async () => {
    const { impl } = fakeFetch({
      'GET /users/u/public-key': () => [
        200,
        { public_key: 'UEs=', key_version: 0 },
      ],
    });
    const api = new ConcordApi('https://api.example.test', MACHINE, impl);
    await expect(api.publicKey('u')).rejects.toThrow('Invalid API response');
  });

  const signedIn = (routes: Record<string, Route>) => {
    const fake = fakeFetch({
      'POST /auth/login': () => [
        200,
        {
          access_token: 'a1',
          refresh_token: 'r1',
          session_id: 's1',
          user: { id: ME },
          e2ee_keys: {
            wrapped_private_key: 'V1JBUA==', // pragma: allowlist secret
            key_derivation_salt: 'U0FMVA==',
            key_derivation_alg: 'argon2id',
          },
        },
      ],
      ...routes,
    });
    const api = new ConcordApi('https://api.example.test', MACHINE, fake.impl);
    return { api, ...fake };
  };

  it('summarises DM conversations for the list', async () => {
    const { api } = signedIn({
      'GET /dm/conversations': () => [
        200,
        {
          conversations: [
            {
              id: 'd1',
              created_at: 't0',
              unread_count: 3,
              participants: [
                { user_id: ME, username: 'me' },
                { user_id: PEER, username: 'peer', display_name: 'Peer P' },
              ],
              last_message: { created_at: 't1' },
            },
            {
              id: 'd2',
              name: 'Team',
              created_at: 't2',
              unread_count: 'x',
              participants: [],
            },
            {
              id: 'd3',
              created_at: 't3',
              participants: [{ user_id: ME, username: 'me' }],
            },
          ],
        },
      ],
    });
    await expect(api.conversations()).rejects.toThrow('Not signed in');
    await api.login(signInFields());
    expect(await api.conversations()).toEqual([
      { id: 'd1', title: 'Peer P', unreadCount: 3, lastActivity: 't1' },
      { id: 'd2', title: 'Team', unreadCount: 0, lastActivity: 't2' },
      { id: 'd3', title: 'Notes to self', unreadCount: 0, lastActivity: 't3' },
    ]);
  });

  it('refreshes once on 401, shares the rotation and retries', async () => {
    let refreshes = 0;
    const { api, calls } = signedIn({
      'POST /auth/refresh': () => {
        refreshes += 1;
        return [
          200,
          { access_token: 'a2', refresh_token: 'r2', session_id: 's2' },
        ];
      },
      'POST /auth/ws-ticket': () =>
        calls.at(-1)?.headers.Authorization === 'Bearer a2'
          ? [200, { ticket: 'tkt' }]
          : [401, { code: 'token_expired' }],
    });
    await api.login(signInFields());
    expect(await Promise.all([api.wsTicket(), api.wsTicket()])).toEqual([
      'tkt',
      'tkt',
    ]);
    expect(refreshes).toBe(1);
    const refresh = calls.find(c => c.key === 'POST /auth/refresh');
    expect(refresh?.headers['X-Refresh-Token']).toBe('r1');
    expect(api.userId).toBe(ME);
  });

  it('fetches DM keys and history for decryption', async () => {
    const { api, calls } = signedIn({
      'GET /e2ee/keys/c1': () => [
        200,
        { key: { wrapped_key: 'd3JhcA==', key_version: 4 } },
      ],
      'GET /e2ee/keys/c1?version=2': () => [
        200,
        { key: { wrapped_key: 'b2xk', key_version: 2 } },
      ],
      'GET /e2ee/keys/bad': () => [
        200,
        { key: { wrapped_key: 'x', key_version: 0 } },
      ],
      'GET /dm/conversations/c1/messages': () => [
        200,
        {
          messages: [
            {
              id: 'm3',
              user_id: ME,
              username: 'me',
              content: 'Yw==',
              // The server's type for an ordinary message (dm_messages.type default).
              type: 'user',
              key_version: 4,
              created_at: 't3',
              // Desktop sends a file with the text " "; the details sit beside it.
              attachments: [
                {
                  id: 'a1',
                  file_type: 'photo',
                  mime_type: 'image/png',
                  file_size: 2048,
                },
                { id: 'a2', file_type: 'file', file_size: -1 },
                { file_type: 'photo', file_size: 1 },
                'junk',
              ],
            },
            {
              id: 'expiry',
              user_id: PEER,
              username: 'peer',
              content: '',
              type: 'expiration_event',
              key_version: 4,
              created_at: 't2b',
            },
            {
              id: 'call',
              user_id: PEER,
              username: 'peer',
              content: '',
              type: 'call_event',
              key_version: 4,
              created_at: 't2',
            },
            {
              id: 'm1',
              user_id: PEER,
              username: 'peer',
              display_name: 'Peer P',
              content: 'Yg==',
              key_version: 2,
              created_at: 't1',
            },
            {
              id: 'm0',
              user_id: PEER,
              username: 'peer',
              display_name: '',
              content: 'YQ==',
              created_at: 't0',
            },
          ],
        },
      ],
      'POST /dm/conversations/c1/read': () => [200, {}],
    });
    await api.login(signInFields());
    expect(await api.dmKey('c1')).toEqual({
      wrappedKey: 'd3JhcA==',
      keyVersion: 4,
    });
    expect(await api.dmKey('c1', 2)).toEqual({
      wrappedKey: 'b2xk',
      keyVersion: 2,
    });
    await expect(api.dmKey('bad')).rejects.toThrow('Invalid API response');
    // Oldest first, server-authored rows left out, an unlabelled row kept as epoch 0.
    expect(await api.dmHistory('c1')).toEqual([
      {
        id: 'm0',
        userId: PEER,
        sender: 'peer',
        content: 'YQ==',
        keyVersion: 0,
        createdAt: 't0',
        attachments: [],
      },
      {
        id: 'm1',
        userId: PEER,
        sender: 'Peer P',
        content: 'Yg==',
        keyVersion: 2,
        createdAt: 't1',
        attachments: [],
      },
      {
        id: 'm3',
        userId: ME,
        sender: 'me',
        content: 'Yw==',
        keyVersion: 4,
        createdAt: 't3',
        // Malformed summaries are dropped rather than failing the page.
        attachments: [
          {
            id: 'a1',
            fileType: 'photo',
            fileSize: 2048,
            mimeType: 'image/png',
          },
        ],
      },
    ]);
    await api.markDmRead('c1');
    expect(calls.at(-1)?.key).toBe('POST /dm/conversations/c1/read');
  });

  it('resolves a GIF through the proxy, loaded with the session headers', async () => {
    const media = 'https://static.klipy.com/ii/x/cat.gif';
    const { api, calls } = signedIn({
      'GET /klipy/gifs/items?slugs=cat-1&format_filter=gif': () => [
        200,
        {
          data: {
            data: [
              {
                file: { md: { gif: { url: media, width: 320, height: 240 } } },
              },
            ],
          },
        },
      ],
      'GET /klipy/gifs/items?slugs=flat&format_filter=gif': () => [
        200,
        { data: [{ preview: { gif: { url: media } } }] },
      ],
      'GET /klipy/gifs/items?slugs=plain&format_filter=gif': () => [
        200,
        { data: [{ file: { gif: { url: 'http://static.klipy.com/a.gif' } } }] },
      ],
      'GET /klipy/gifs/items?slugs=gone&format_filter=gif': () => [
        200,
        { result: [] },
      ],
      'GET /klipy/gifs/items?slugs=boom&format_filter=gif': () => [500, {}],
    });
    await api.login(signInFields());
    const gif = await api.gif('cat-1');
    expect(gif).toEqual({
      uri: `https://api.example.test/api/v1/klipy/media?url=${encodeURIComponent(
        media,
      )}`,
      width: 320,
      height: 240,
    });
    const { headers } = await api.mediaSource(gif!.uri);
    expect(headers).toEqual(
      expect.objectContaining({
        Authorization: 'Bearer a1',
        'X-Session-ID': 's1',
        'X-Machine-Id': MACHINE,
      }),
    );
    expect(headers.Accept).toBeUndefined();
    // The session headers go only to this server's media proxy.
    await expect(api.mediaSource(media)).rejects.toThrow();
    await expect(
      api.mediaSource('https://api.example.test/api/v1/auth/logout'),
    ).rejects.toThrow();
    expect(await api.gif('flat')).toEqual(
      expect.objectContaining({ width: undefined, height: undefined }),
    );
    // Only https renditions, only found GIFs, only servers that run KLIPY.
    expect(await api.gif('plain')).toBeNull();
    expect(await api.gif('gone')).toBeNull();
    expect(await api.gif('nokey')).toBeNull();
    await expect(api.gif('boom')).rejects.toThrow();
    // A slug that is not the server's shape never reaches a request path.
    const before = calls.length;
    expect(await api.gif('../auth/logout')).toBeNull();
    expect(await api.gif('')).toBeNull();
    expect(calls).toHaveLength(before);
  });

  it('hands out the attachment download with the session headers', async () => {
    const { api, calls } = signedIn({});
    await api.login(signInFields());
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const { url, headers } = await api.attachmentRequest(id);
    expect(url).toBe(`https://api.example.test/api/v1/media/attachments/${id}`);
    expect(headers).toEqual(
      expect.objectContaining({ Authorization: 'Bearer a1' }),
    );
    // Only a server-shaped id goes into the path.
    const before = calls.length;
    await expect(api.attachmentRequest('../auth/logout')).rejects.toThrow(
      'Invalid attachment id',
    );
    expect(calls).toHaveLength(before);
  });

  it('rotates before a GIF request instead of after its 401', async () => {
    let issued = 1;
    const { api, calls } = signedIn({
      'POST /auth/login': () => [
        200,
        {
          access_token: 'a1',
          refresh_token: 'r1',
          session_id: 's1',
          expires_in: 900,
          user: { id: ME },
          e2ee_keys: {
            wrapped_private_key: 'V1JBUA==', // pragma: allowlist secret
            key_derivation_salt: 'U0FMVA==',
            key_derivation_alg: 'argon2id',
          },
        },
      ],
      'POST /auth/refresh': () => {
        issued += 1;
        return [
          200,
          {
            access_token: `a${issued}`,
            refresh_token: `r${issued}`,
            session_id: 's1',
            expires_in: 900,
          },
        ];
      },
      'GET /klipy/gifs/items?slugs=cat-1&format_filter=gif': () => [401, {}],
      'GET /users/me/privacy': () => [
        200,
        { privacy: { load_gifs_automatically: true } },
      ],
    });
    const now = jest.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1_000_000);
      await api.login(signInFields());
      const uri = 'https://api.example.test/api/v1/klipy/media?url=x';
      // Fresh: no rotation. A 401 from the GIF proxy may be KLIPY's, so none then either.
      expect((await api.mediaSource(uri)).headers.Authorization).toBe(
        'Bearer a1',
      );
      await expect(api.gif('cat-1')).rejects.toThrow();
      expect(calls.filter(c => c.key === 'POST /auth/refresh')).toHaveLength(0);
      // Under a minute left: rotate first, so the image carries a live token.
      now.mockReturnValue(1_000_000 + 14.5 * 60_000);
      expect((await api.mediaSource(uri)).headers.Authorization).toBe(
        'Bearer a2',
      );
      expect(calls.filter(c => c.key === 'POST /auth/refresh')).toHaveLength(1);
      expect(await api.loadGifsAutomatically()).toBe(true);
    } finally {
      now.mockRestore();
    }
  });

  it('reads the GIF setting as off unless the server says on', async () => {
    const { api } = signedIn({
      'GET /users/me/privacy': () => [200, { privacy: {} }],
    });
    await api.login(signInFields());
    expect(await api.loadGifsAutomatically()).toBe(false);
  });

  it('reports every rotation and resumes a saved session', async () => {
    const { api } = signedIn({
      'POST /auth/refresh': () => [
        200,
        { access_token: 'a2', refresh_token: 'r2', session_id: 's1' },
      ],
    });
    expect(api.saved()).toBeNull();
    const rotated = jest.fn();
    api.onRotated = rotated;
    await api.login(signInFields());
    await api.refresh();
    expect(rotated).toHaveBeenCalledTimes(2);
    const saved = api.saved();
    expect(saved).toEqual({
      refreshToken: 'r2',
      sessionId: 's1',
      userId: ME,
    });

    const { api: next, calls } = signedIn({
      'POST /auth/refresh': () => [
        200,
        { access_token: 'a3', refresh_token: 'r3', session_id: 's1' },
      ],
      'POST /auth/ws-ticket': () => [200, { ticket: 'tkt' }],
    });
    // A tampered record's extra fields are not picked up.
    await next.resume({
      ...(saved as NonNullable<typeof saved>),
      accessToken: 'INJECTED',
    } as NonNullable<typeof saved>);
    const refresh = calls.find(c => c.key === 'POST /auth/refresh');
    expect(refresh?.headers['X-Refresh-Token']).toBe('r2');
    // No access token yet, so none is sent.
    expect(refresh?.headers.Authorization).toBeUndefined();
    await next.wsTicket();
    expect(calls.at(-1)?.headers.Authorization).toBe('Bearer a3');
    expect(next.userId).toBe(ME);
  });

  it('keeps a resumed session through a network failure, not a refusal', async () => {
    const saved = { refreshToken: 'r1', sessionId: 's1', userId: ME };
    const offline = new ConcordApi(
      'https://api.example.test',
      MACHINE,
      (async () => {
        throw new TypeError('Network request failed');
      }) as unknown as typeof fetch,
    );
    await offline.resume(saved);
    expect(offline.saved()).toEqual(saved);

    const { api } = signedIn({
      'POST /auth/refresh': () => [401, { code: 'invalid_refresh' }],
    });
    const expired = jest.fn();
    api.onExpired = expired;
    await expect(api.resume(saved)).rejects.toMatchObject({ status: 401 });
    expect(expired).toHaveBeenCalledTimes(1);
    expect(api.saved()).toBeNull();
  });

  it('ends the session when the refresh token is refused', async () => {
    const { api } = signedIn({
      'POST /auth/refresh': () => [401, { code: 'invalid_refresh' }],
      'POST /auth/ws-ticket': () => [401, { code: 'token_expired' }],
    });
    await api.login(signInFields());
    const expired = jest.fn();
    api.onExpired = expired;
    await expect(api.wsTicket()).rejects.toMatchObject({ status: 401 });
    expect(expired).toHaveBeenCalledTimes(1);
    expect(() => api.userId).toThrow('Not signed in');
    await expect(api.refresh()).rejects.toThrow('Not signed in');
  });

  it('retries only once and never on credential routes', async () => {
    let tickets = 0;
    let refreshes = 0;
    const { api } = signedIn({
      'POST /auth/refresh': () => {
        refreshes += 1;
        return [
          200,
          { access_token: 'a2', refresh_token: 'r2', session_id: 's2' },
        ];
      },
      'POST /auth/ws-ticket': () => {
        tickets += 1;
        return [401, { code: 'token_expired' }];
      },
      'POST /auth/mfa/verify': () => [401, { code: 'invalid_code' }],
    });
    await api.login(signInFields());
    await expect(api.wsTicket()).rejects.toMatchObject({ status: 401 });
    expect(tickets).toBe(2);
    await expect(api.verifyMfa('c', 'totp', '1')).rejects.toMatchObject({
      status: 401,
    });
    expect(refreshes).toBe(1);
    expect(api.userId).toBe(ME);
  });

  it('does not revive a session logged out during a rotation', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { impl } = signedIn({
      'POST /auth/logout': () => [200, {}],
    });
    const slow = jest.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/auth/refresh')) {
        await gate;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: 'a2',
            refresh_token: 'r2',
            session_id: 's2',
          }),
        } as Response;
      }
      return impl(url, init);
    });
    const racing = new ConcordApi(
      'https://api.example.test',
      MACHINE,
      slow as unknown as typeof fetch,
    );
    await racing.login(signInFields());
    const rotation = racing.refresh();
    await racing.logout();
    release();
    await rotation;
    expect(() => racing.userId).toThrow('Not signed in');
  });

  it('logs out with its refresh token and clears the session even on failure', async () => {
    const { api, calls } = signedIn({
      'POST /auth/logout': () => [500, {}],
    });
    await api.logout();
    await api.login(signInFields());
    await expect(api.logout()).rejects.toMatchObject({ status: 500 });
    expect(() => api.userId).toThrow('Not signed in');
    const logout = calls.find(c => c.key === 'POST /auth/logout');
    expect(logout?.headers['X-Refresh-Token']).toBe('r1');
    expect(logout?.headers.Authorization).toBe('Bearer a1');
  });

  it('preserves the actual reconnect owner and floor through a token/session rotation', async () => {
    const { api } = signedIn({
      'POST /auth/refresh': () => [
        200,
        { access_token: 'a2', refresh_token: 'r2', session_id: 's2' },
      ],
    });
    await api.login(signInFields());
    const owner = api.wsReconnect;
    owner.recordOverload(30000);
    expect(() => owner.assertCanOpen()).toThrow(WsReconnectCooldownError);
    await api.refresh();
    expect(api.saved()?.sessionId).toBe('s2');
    expect(api.wsReconnect).toBe(owner);
    expect(owner.active).toBe(true);
    expect(() => owner.assertCanOpen()).toThrow(WsReconnectCooldownError);
  });

  it.each([false, true])(
    'retires an actual refused refresh before optional expiry notification (%s)',
    async observeExpiry => {
      const { api } = signedIn({
        'POST /auth/refresh': () => [401, { code: 'invalid_refresh' }],
      });
      await api.login(signInFields());
      const owner = api.wsReconnect;
      const activeAtExpiry: boolean[] = [];
      if (observeExpiry)
        api.onExpired = () => {
          activeAtExpiry.push(owner.active);
        };
      expect(owner.active).toBe(true);
      await expect(api.refresh()).rejects.toMatchObject({ status: 401 });
      expect(api.saved()).toBeNull();
      expect(api.wsReconnect).toBe(owner);
      expect(owner.active).toBe(false);
      expect(() => owner.assertCanOpen()).toThrow();
      expect(activeAtExpiry).toEqual(observeExpiry ? [false] : []);
    },
  );

  it('retires direct logout synchronously before pending server cleanup, including failure', async () => {
    let release: () => void = () => undefined;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    const { impl } = signedIn({
      'POST /auth/logout': () => [500, {}],
    });
    const delayed = jest.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/auth/logout')) await pending;
      return impl(url, init);
    });
    const api = new ConcordApi(
      'https://api.example.test',
      MACHINE,
      delayed as unknown as typeof fetch,
    );
    await api.login(signInFields());
    const owner = api.wsReconnect;
    expect(owner.active).toBe(true);
    const loggingOut = api.logout();
    const failure = loggingOut.catch(error => error);
    try {
      expect(owner.active).toBe(false);
      expect(() => owner.assertCanOpen()).toThrow();
    } finally {
      release();
    }
    expect(await failure).toMatchObject({ status: 500 });
    expect(api.wsReconnect).toBe(owner);
    expect(owner.active).toBe(false);
  });

  it('retires direct logout even without an authenticated session', async () => {
    const { impl, calls } = fakeFetch({});
    const api = new ConcordApi('https://api.example.test', MACHINE, impl);
    const owner = api.wsReconnect;
    const loggingOut = api.logout();
    expect(owner.active).toBe(false);
    expect(() => owner.assertCanOpen()).toThrow();
    await loggingOut;
    expect(calls).toEqual([]);
    expect(
      new ConcordApi('https://api.example.test', MACHINE, impl).wsReconnect
        .active,
    ).toBe(true);
  });

  it('allows plain http only for localhost', () => {
    expect(checkBaseUrl('http://localhost:8080')).toBe('http://localhost:8080');
    expect(checkBaseUrl('https://api.example.test')).toBe(
      'https://api.example.test',
    );
    expect(() => checkBaseUrl('http://10.0.0.5:8080')).toThrow(
      'local dev stack',
    );
    expect(() => checkBaseUrl('ftp://x')).toThrow('Invalid');
    expect(() => checkBaseUrl('https://a@b')).toThrow('Invalid');
    expect(() => checkBaseUrl('https://evil.test?x')).toThrow('Invalid');
    expect(() => checkBaseUrl('http://localhost@evil.test')).toThrow('Invalid');
  });

  it('aborts a request that stalls past its deadline', async () => {
    const stalled = jest.fn(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) =>
          init.signal.addEventListener('abort', () =>
            reject(new Error('aborted')),
          ),
        ),
    );
    const api = new ConcordApi(
      'http://localhost:8080',
      MACHINE,
      stalled as unknown as typeof fetch,
      10,
    );
    await expect(api.findUserId('anyone')).rejects.toThrow('timed out');
  });

  it('times out when headers arrive but the body stalls', async () => {
    const stalledBody = jest.fn(
      async (_url: string, init: { signal: AbortSignal }) =>
        ({
          ok: true,
          status: 200,
          json: () =>
            new Promise((_resolve, reject) =>
              init.signal.addEventListener('abort', () =>
                reject(new Error('aborted')),
              ),
            ),
        }) as unknown as Response,
    );
    const api = new ConcordApi(
      'http://localhost:8080',
      MACHINE,
      stalledBody as unknown as typeof fetch,
      10,
    );
    await expect(api.distributeDmKey('c', {}, {})).rejects.toThrow('timed out');
  });

  it('surfaces a failed body read instead of treating it as empty', async () => {
    const broken = jest.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          json: () => Promise.reject(new TypeError('network lost')),
        }) as unknown as Response,
    );
    const api = new ConcordApi(
      'http://localhost:8080',
      MACHINE,
      broken as unknown as typeof fetch,
    );
    await expect(api.distributeDmKey('c', {}, {})).rejects.toThrow(
      'network lost',
    );
  });

  it('builds the WS URL, reports API errors by status and refuses unknown peers', async () => {
    const { impl } = fakeFetch({
      'GET /users/search?q=nobody': () => [200, { users: [] }],
      'POST /auth/ws-ticket': () => [401, { code: 'unauthorized' }],
    });
    const api = new ConcordApi('https://api.example.test', MACHINE, impl);
    expect(api.wsUrl('a b')).toBe(
      'wss://api.example.test/api/v1/ws?ticket=a%20b',
    );
    expect(() => api.userId).toThrow('Not signed in');
    await expect(api.findUserId('nobody')).rejects.toThrow('User not found');
    const error = await api.wsTicket().catch(e => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, code: 'unauthorized' });
    expect(error.message).toBe('Concord API 401 unauthorized');
  });

  it('sends the app version and platform on requests and the socket URL', async () => {
    const { impl, calls } = fakeFetch({
      'POST /auth/ws-ticket': () => [200, { ticket: 't' }],
    });
    const api = new ConcordApi('https://api.example.test', MACHINE, impl);
    api.client = async () => ({ platform: 'ios', version: '1.0.0' });
    await api.wsTicket().catch(() => {});
    expect(calls[0].headers).toMatchObject({
      'X-Concord-Client-Version': '1.0.0',
      'X-Concord-Client-Platform': 'ios',
    });
    expect(api.wsUrl('t')).toBe(
      'wss://api.example.test/api/v1/ws?ticket=t&client_version=1.0.0&client_platform=ios',
    );
  });

  it('normalises the bundle version to major.minor.patch', () => {
    expect(clientVersion('1.0(5)')).toBe('1.0.0');
    expect(clientVersion('2.3.4(17)')).toBe('2.3.4');
    expect(clientVersion('1')).toBe('1.0.0');
    // Only a closed, trailing "(build)" is cut.
    expect(clientVersion('2.1(7')).toBe('2.1(7.0');
  });

  it('treats a malformed body as empty and rejects invalid shapes', async () => {
    const malformed = (status: number) =>
      jest.fn(
        async () =>
          ({
            ok: status < 300,
            status,
            json: () => Promise.reject(new SyntaxError('Unexpected token')),
          }) as unknown as Response,
      ) as unknown as typeof fetch;
    const failing = new ConcordApi(
      'http://localhost:8080',
      MACHINE,
      malformed(500),
    );
    const error = await failing.wsTicket().catch(e => e);
    expect(error).toMatchObject({ status: 500, code: undefined });
    const empty = new ConcordApi(
      'http://localhost:8080',
      MACHINE,
      malformed(200),
    );
    await expect(empty.distributeDmKey('c', {}, {})).resolves.toBeUndefined();

    const { impl, calls } = fakeFetch({
      'POST /auth/login': () => [200, { access_token: '', user: { id: ME } }],
      'GET /users/search?q=x': () => [200, { users: ['not-an-object'] }],
    });
    const api = new ConcordApi('https://api.example.test', MACHINE, impl);
    await expect(api.login(signInFields())).rejects.toThrow('Invalid API response');
    await expect(api.findUserId('x')).rejects.toThrow('Invalid API response');
    expect(calls.every(c => c.headers.Authorization === undefined)).toBe(true);
  });
});

describe('DmSocket', () => {
  it('subscribes, sends with an ack and receives the peer message', async () => {
    let fake!: FakeSocket;
    const dm = await DmSocket.open(
      'ws://x',
      () =>
        (fake = new FakeSocket((frame, socket) => {
          if (frame.type === 'subscribe_dm') {
            // A reply for another conversation must not settle this subscribe.
            socket.emit('dm_subscribed', { conversation_id: 'other' });
            socket.emit('dm_subscribed', frame.data);
          }
          if (frame.type === 'dm_message') {
            socket.emit('dm_message_ack', { nonce: 'n0', id: 'wrong' });
            socket.emit('dm_message_ack', {
              nonce: frame.data.nonce,
              id: 'm1',
            });
            socket.emit('dm_message', {
              id: 'spoof',
              conversation_id: CONV,
              user_id: 'intruder',
              content: 'cipher',
              key_version: 1,
            });
            socket.emit('dm_message', {
              id: 'm2',
              conversation_id: CONV,
              user_id: PEER,
              content: 'cipher',
              key_version: 1,
              attachments: [
                {
                  id: 'a1',
                  file_type: 'video',
                  mime_type: 'video/mp4',
                  file_size: 9,
                },
              ],
            });
          }
        })),
    );
    await dm.subscribe(CONV);
    const live: string[] = [];
    dm.onMessage = m => live.push(m.id);
    const reply = dm.nextMessage(CONV, PEER);
    expect(await dm.send(CONV, 'c', 1, 'n1')).toEqual({
      id: 'm1',
      attachments: [],
    });
    expect(await reply).toEqual({
      id: 'm2',
      conversationId: CONV,
      userId: PEER,
      content: 'cipher',
      keyVersion: 1,
      attachments: [
        { id: 'a1', fileType: 'video', fileSize: 9, mimeType: 'video/mp4' },
      ],
    });
    // The live listener sees every valid frame; filtering is the caller's job.
    expect(live).toEqual(['spoof', 'm2']);
    const pending = dm.nextMessage(CONV, PEER);
    dm.close();
    await expect(pending).rejects.toThrow('Socket closed');
    expect(fake.closed).toBe(true);
    // Sending after close rejects with the socket's error and leaves no waiter behind.
    await expect(dm.send(CONV, 'c', 1, 'n2')).rejects.toThrow('not open');
    await expect(dm.subscribe(CONV)).rejects.toThrow('not open');
  });

  it('closes and silences a socket that never opens', async () => {
    jest.useFakeTimers();
    try {
      const socket = new FakeSocket(() => undefined, false);
      const opening = DmSocket.open('ws://x', () => socket, 50);
      const lateOpen = socket.onopen;
      expect(lateOpen).not.toBeNull();
      const failure = opening.catch(e => e);
      jest.advanceTimersByTime(50);
      expect(String(await failure)).toContain('timed out');
      expect(socket.closed).toBe(true);
      expect(socket.onopen).toBeNull();
      expect(socket.onerror).toBeNull();
      // A late open from the old handler cannot turn the failure into a socket.
      lateOpen?.();
      expect(String(await opening.catch(e => e))).toContain('timed out');
    } finally {
      jest.useRealTimers();
    }
  });

  it('maps the sender and time of live messages', async () => {
    let socket!: FakeSocket;
    const dm = await DmSocket.open(
      'ws://x',
      () => (socket = new FakeSocket(() => undefined)),
    );
    const got: Array<[string | undefined, string | undefined]> = [];
    dm.onMessage = m => got.push([m.sender, m.createdAt]);
    const frame = { conversation_id: CONV, user_id: PEER, content: 'c' };
    socket.emit('dm_message', {
      ...frame,
      id: 'a',
      key_version: 1,
      display_name: 'Peer P',
      username: 'peer',
      created_at: 't',
    });
    socket.emit('dm_message', {
      ...frame,
      id: 'b',
      key_version: 1,
      display_name: '',
      username: 'peer',
    });
    socket.emit('dm_message', { ...frame, id: 'c', key_version: 1 });
    expect(got).toEqual([
      ['Peer P', 't'],
      ['peer', undefined],
      [undefined, undefined],
    ]);
  });

  it('ignores malformed and unrelated frames and fails waiters on error frames', async () => {
    let socket!: FakeSocket;
    const dm = await DmSocket.open(
      'ws://x',
      () => (socket = new FakeSocket(() => undefined)),
    );
    const pending = dm.nextMessage(CONV, PEER);
    socket.onmessage?.({ data: 'not json' });
    socket.onmessage?.({ data: 42 });
    socket.emit('dm_message', {
      id: 'x',
      conversation_id: CONV,
      user_id: PEER,
      content: 'c',
      key_version: 0,
    });
    socket.emit('dm_message', {
      id: 'x',
      conversation_id: 'other',
      user_id: PEER,
      content: 'c',
      key_version: 1,
    });
    socket.emit('error', { message: 'nope' });
    await expect(pending).rejects.toThrow('Server error frame');
    const closed = dm.nextMessage(CONV, PEER);
    const dropped = jest.fn();
    dm.onDropped = dropped;
    socket.onclose?.();
    await expect(closed).rejects.toThrow('Socket closed');
    expect(dropped).toHaveBeenCalledTimes(1);
  });

  it('rejects only the matching DM send for a correlated capacity refusal', async () => {
    let socket!: FakeSocket;
    const dm = await DmSocket.open(
      'ws://x',
      () => (socket = new FakeSocket(() => undefined)),
    );

    const refused = dm.send(CAPACITY_CONV, 'first', 1, 'nonce-refused').then(
      value => ({ state: 'resolved' as const, value }),
      error => ({ state: 'rejected' as const, error }),
    );
    const accepted = dm.send(OTHER_CONV, 'second', 1, 'nonce-accepted').then(
      value => ({ state: 'resolved' as const, value }),
      error => ({ state: 'rejected' as const, error }),
    );
    socket.emit('error', {
      code: 'message_storage_capacity',
      conversation_id: CAPACITY_CONV,
      nonce: 'nonce-refused',
    });
    socket.emit('dm_message_ack', {
      nonce: 'nonce-accepted',
      id: 'accepted-id',
    });

    const refusedResult = await refused;
    expect(refusedResult.state).toBe('rejected');
    if (refusedResult.state === 'rejected') {
      expect(refusedResult.error).toMatchObject({
        name: 'MessageStorageCapacityError',
        message: 'The server has reached its message storage limit.',
      });
    }
    await expect(accepted).resolves.toEqual({
      state: 'resolved',
      value: { id: 'accepted-id', attachments: [] },
    });
  });

  it('ignores a capacity correlation nonce exceeding 128 UTF-8 bytes', async () => {
    let socket!: FakeSocket;
    const dm = await DmSocket.open(
      'ws://x',
      () => (socket = new FakeSocket(() => undefined)),
    );
    // 43 UTF-16 units, but 129 UTF-8 bytes. The wire limit is bytes.
    const oversizedNonce = '€'.repeat(43);
    expect(oversizedNonce.length).toBeLessThan(128);

    const pending = dm
      .send(CAPACITY_CONV, 'ciphertext', 1, oversizedNonce)
      .then(
        value => ({ state: 'resolved' as const, value }),
        error => ({ state: 'rejected' as const, error }),
      );
    socket.emit('error', {
      code: 'message_storage_capacity',
      conversation_id: CAPACITY_CONV,
      nonce: oversizedNonce,
    });
    socket.emit('dm_message_ack', {
      nonce: oversizedNonce,
      id: 'ack-after-invalid-refusal',
    });

    await expect(pending).resolves.toEqual({
      state: 'resolved',
      value: { id: 'ack-after-invalid-refusal', attachments: [] },
    });
  });

  it('keeps legacy code-only capacity refusals typed with the fixed copy', async () => {
    let socket!: FakeSocket;
    const dm = await DmSocket.open(
      'ws://x',
      () => (socket = new FakeSocket(() => undefined)),
    );

    const pending = dm
      .send(CAPACITY_CONV, 'ciphertext', 1, 'nonce-legacy')
      .then(
        value => ({ state: 'resolved' as const, value }),
        error => ({ state: 'rejected' as const, error }),
      );
    socket.emit('error', { code: 'message_storage_capacity' });

    const result = await pending;
    expect(result.state).toBe('rejected');
    if (result.state === 'rejected') {
      expect(result.error).toMatchObject({
        name: 'MessageStorageCapacityError',
        message: 'The server has reached its message storage limit.',
      });
    }
  });

  it('settles every matching waiter and retains unrelated waiters', async () => {
    let socket!: FakeSocket;
    const dm = await DmSocket.open(
      'ws://x',
      () => (socket = new FakeSocket(() => undefined)),
    );
    const first = dm.nextMessage(CONV, PEER);
    const second = dm.nextMessage(CONV, PEER);
    const unrelated = dm.nextMessage('other', PEER);
    socket.emit('dm_message', {
      id: 'shared',
      conversation_id: CONV,
      user_id: PEER,
      content: 'ciphertext',
      key_version: 1,
    });
    await expect(first).resolves.toMatchObject({ id: 'shared' });
    await expect(second).resolves.toMatchObject({ id: 'shared' });
    dm.close();
    await expect(unrelated).rejects.toThrow('Socket closed');
  });

  it('times out waits and failed opens', async () => {
    const dm = await DmSocket.open(
      'ws://x',
      () => new FakeSocket(() => undefined),
      10,
    );
    await expect(dm.nextMessage(CONV, PEER)).rejects.toThrow(
      'Timed out waiting for dm_message',
    );
    let failingClosed = false;
    const failing = {
      send() {},
      close() {
        failingClosed = true;
      },
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
    } as SocketLike;
    const opening = DmSocket.open('ws://x', () => failing, 1000);
    failing.onerror?.();
    await expect(opening).rejects.toThrow('failed to open');
    expect(failingClosed).toBe(true);
    await expect(
      DmSocket.open('ws://x', () => ({ ...failing }), 5),
    ).rejects.toThrow('open timed out');
  });
});

describe('createSocket', () => {
  it('opens a native WebSocket with the mobile origin header', () => {
    const created: unknown[][] = [];
    const original = globalThis.WebSocket;
    globalThis.WebSocket = jest.fn(function (
      this: unknown,
      ...args: unknown[]
    ) {
      created.push(args);
    }) as unknown as typeof WebSocket;
    try {
      createSocket('wss://api.example.test/api/v1/ws?ticket=t');
    } finally {
      globalThis.WebSocket = original;
    }
    expect(MOBILE_ORIGIN).toBe('app://concord-mobile');
    expect(created).toEqual([
      [
        'wss://api.example.test/api/v1/ws?ticket=t',
        undefined,
        { headers: { Origin: 'app://concord-mobile' } },
      ],
    ]);
  });
});

/** Manual native delivery: no auto-open/reply timers can hide lifecycle effects. */
class BudgetSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event?: { code?: unknown; reason?: unknown }) => void) | null =
    null;
  sent: unknown[] = [];
  closeCount = 0;
  send(raw: string) {
    if (this.closeCount) throw new Error('Socket is not open');
    this.sent.push(JSON.parse(raw));
  }
  close() {
    this.closeCount += 1;
  }
  frame(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
  ack(nonce = 'budget-nonce') {
    this.frame({ type: 'dm_message_ack', data: { nonce, id: 'budget-ack' } });
  }
}

function openBudgetSocket(options?: {
  isCurrent?: () => boolean;
  onOverload?: (retryAfterMs: number) => void;
  signal?: AbortSignal;
}) {
  const socket = new BudgetSocket();
  const opening = DmSocket.open(
    'wss://api.example.test/ws',
    () => socket,
    1000,
    options,
  );
  return { socket, opening };
}

const budgetPeerFrame = {
  type: 'dm_message',
  data: {
    id: 'budget-peer',
    conversation_id: CONV,
    user_id: PEER,
    content: 'cipher',
    key_version: 1,
  },
};

describe('DmSocket budget compatibility and native ownership', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it.each([
    ['retry_after_ms=100', 100],
    ['retry_after_ms=30000', 30000],
    ['retry_after_ms=100\n', 1000],
    [undefined, 1000],
  ])(
    'records a connecting 1013 once before rejecting (%s)',
    async (reason, delay) => {
      let now = 0;
      const gate = new WsReconnectGate(() => now);
      const onOverload = jest.fn((ms: number) => gate.recordOverload(ms));
      const { socket, opening } = openBudgetSocket({
        isCurrent: () => gate.active,
        onOverload,
      });
      const failure = opening.catch(error => error);
      const nativeClose = socket.onclose;
      expect(nativeClose).not.toBeNull();
      nativeClose?.({ code: 1013, reason });
      expect(await failure).toBeInstanceOf(Error);
      expect(onOverload).toHaveBeenCalledTimes(1);
      expect(onOverload).toHaveBeenCalledWith(delay);
      expect(socket.closeCount).toBe(1);
      expect(jest.getTimerCount()).toBe(0);
      now = delay as number;
      // A captured duplicate cannot extend the floor by the same delay again.
      nativeClose?.({ code: 1013, reason });
      expect(onOverload).toHaveBeenCalledTimes(1);
      expect(() => gate.assertCanOpen()).not.toThrow();
    },
  );

  it.each([1000, '1013', undefined])(
    'does not coerce ordinary connecting close code %s',
    async code => {
      const onOverload = jest.fn();
      const { socket, opening } = openBudgetSocket({ onOverload });
      const failure = opening.catch(error => error);
      expect(socket.onclose).not.toBeNull();
      socket.onclose?.({ code, reason: 'retry_after_ms=30000' });
      expect(await failure).toBeInstanceOf(Error);
      expect(onOverload).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('records an immediate live close before late drop ownership attaches', async () => {
    const effects: string[] = [];
    const { socket, opening } = openBudgetSocket({
      onOverload: ms => effects.push(`floor:${ms}`),
    });
    socket.onopen?.();
    const nativeClose = socket.onclose;
    nativeClose?.({ code: 1013, reason: 'retry_after_ms=100' });
    const dm = await opening;
    dm.onDropped = () => effects.push('drop');
    expect(effects).toEqual(['floor:100', 'drop']);
    nativeClose?.({ code: 1013, reason: 'retry_after_ms=30000' });
    expect(effects).toEqual(['floor:100', 'drop']);
    await expect(dm.subscribe(CONV)).rejects.toBeInstanceOf(Error);
    await expect(dm.send(CONV, 'cipher', 1, 'n')).rejects.toBeInstanceOf(Error);
    expect(socket.sent).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('installs the floor before failing all waiters and notifying a live drop, with no replay', async () => {
    const effects: string[] = [];
    const { socket, opening } = openBudgetSocket({
      onOverload: () => effects.push('floor'),
    });
    socket.onopen?.();
    const dm = await opening;
    const message = dm
      .send(CONV, 'original-cipher', 2, 'original-nonce')
      .catch(() => effects.push('send-failed'));
    const subscription = dm
      .subscribe(CONV)
      .catch(() => effects.push('subscribe-failed'));
    dm.onDropped = () => effects.push('drop');
    socket.onclose?.({ code: 1013, reason: 'retry_after_ms=1000' });
    expect(effects).toEqual(['floor', 'drop']);
    await Promise.all([message, subscription]);
    expect(effects.slice(0, 2)).toEqual(['floor', 'drop']);
    expect(effects.slice(2)).toHaveLength(2);
    expect(effects.slice(2)).toEqual(
      expect.arrayContaining(['send-failed', 'subscribe-failed']),
    );
    jest.advanceTimersByTime(30000);
    expect(socket.sent).toEqual([
      {
        type: 'dm_message',
        data: {
          conversation_id: CONV,
          content: 'original-cipher',
          key_version: 2,
          nonce: 'original-nonce',
        },
      },
      { type: 'subscribe_dm', data: { conversation_id: CONV } },
    ]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each(['error', 'timeout', 'abort'] as const)(
    'retires a %s-first opening and ignores every captured callback',
    async kind => {
      const controller = new AbortController();
      const onOverload = jest.fn();
      const { socket, opening } = openBudgetSocket({
        onOverload,
        signal: controller.signal,
      });
      const callbacks = {
        open: socket.onopen,
        error: socket.onerror,
        close: socket.onclose,
        message: socket.onmessage,
      };
      const failure = opening.catch(error => error);
      if (kind === 'error') socket.onerror?.();
      if (kind === 'timeout') jest.advanceTimersByTime(1000);
      if (kind === 'abort') controller.abort();
      expect(await failure).toBeInstanceOf(Error);
      expect(socket.closeCount).toBe(1);
      callbacks.open?.();
      callbacks.error?.();
      callbacks.close?.({ code: 1013, reason: 'retry_after_ms=30000' });
      callbacks.message?.({ data: JSON.stringify(budgetPeerFrame) });
      jest.advanceTimersByTime(30000);
      expect(socket.closeCount).toBe(1);
      expect(onOverload).not.toHaveBeenCalled();
      expect(socket.sent).toEqual([]);
      expect(socket.onopen).toBeNull();
      expect(socket.onerror).toBeNull();
      expect(socket.onclose).toBeNull();
      expect(socket.onmessage).toBeNull();
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('makes explicit close silent and clears waiters/listeners despite captured callbacks', async () => {
    const onOverload = jest.fn();
    const { socket, opening } = openBudgetSocket({ onOverload });
    socket.onopen?.();
    const dm = await opening;
    const callbacks = {
      open: socket.onopen,
      error: socket.onerror,
      close: socket.onclose,
      message: socket.onmessage,
    };
    const message = jest.fn();
    const dropped = jest.fn();
    dm.onMessage = message;
    dm.onDropped = dropped;
    const waiter = dm.nextMessage(CONV, PEER).catch(error => error);
    dm.close();
    dm.close();
    expect(await waiter).toBeInstanceOf(Error);
    callbacks.open?.();
    callbacks.error?.();
    callbacks.close?.({ code: 1013, reason: 'retry_after_ms=1000' });
    callbacks.message?.({ data: JSON.stringify(budgetPeerFrame) });
    expect(onOverload).not.toHaveBeenCalled();
    expect(dropped).not.toHaveBeenCalled();
    expect(message).not.toHaveBeenCalled();
    expect(socket.closeCount).toBe(1);
    expect(socket.onmessage).toBeNull();
    expect(socket.onclose).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('suppresses callbacks from a live socket after its owner retires', async () => {
    const previous = new WsReconnectGate(() => 0);
    const current = new WsReconnectGate(() => 0);
    const onOverload = jest.fn((ms: number) => previous.recordOverload(ms));
    const { socket, opening } = openBudgetSocket({
      isCurrent: () => previous.active,
      onOverload,
    });
    socket.onopen?.();
    const dm = await opening;
    const message = jest.fn();
    const dropped = jest.fn();
    dm.onMessage = message;
    dm.onDropped = dropped;
    const nativeClose = socket.onclose;
    const nativeMessage = socket.onmessage;
    previous.retire();
    nativeMessage?.({ data: JSON.stringify(budgetPeerFrame) });
    nativeClose?.({ code: 1013, reason: 'retry_after_ms=30000' });
    expect(message).not.toHaveBeenCalled();
    expect(dropped).not.toHaveBeenCalled();
    expect(onOverload).not.toHaveBeenCalled();
    expect(() => current.assertCanOpen()).not.toThrow();
    await expect(dm.subscribe(CONV)).rejects.toBeInstanceOf(Error);
    expect(socket.sent).toEqual([]);
    dm.close();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('drops malformed envelopes before waiter failure and accepts the subsequent actual ack', async () => {
    const onOverload = jest.fn();
    const { socket, opening } = openBudgetSocket({ onOverload });
    socket.onopen?.();
    const dm = await opening;
    const dropped = jest.fn();
    dm.onDropped = dropped;
    const pending = dm.send(CONV, 'cipher', 1, 'budget-nonce');
    const settled = jest.fn();
    const observed = pending.then(
      value => {
        settled('ack');
        return value;
      },
      error => {
        settled('error');
        throw error;
      },
    );
    // Keep a deliberately broken implementation's early rejection handled too.
    observed.catch(() => undefined);
    for (const frame of [
      { type: 'error', data: [] },
      { type: 'error', data: null },
      { type: 'error', data: { code: 'ws_rate_limited' } },
      { type: 'error', data: { code: 'legacy', event_class: 'content' } },
      {
        type: 'error',
        data: {
          code: 'ws_rate_limited',
          event_class: 'content',
          retry_after_ms: '100',
        },
      },
      {
        type: 'error',
        data: {
          code: 'ws_rate_limited',
          event_class: 'unknown',
          retry_after_ms: 100,
        },
      },
    ])
      socket.frame(frame);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    expect(onOverload).not.toHaveBeenCalled();
    expect(dropped).not.toHaveBeenCalled();
    expect(socket.sent).toHaveLength(1);
    socket.ack();
    await expect(observed).resolves.toEqual({
      id: 'budget-ack',
      attachments: [],
    });
    expect(settled).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledWith('ack');
    expect(jest.getTimerCount()).toBe(0);
    dm.close();
  });

  it('fails all waiters with a bounded advisory without closing, setting a floor, or replaying', async () => {
    const gate = new WsReconnectGate(() => 0);
    const onOverload = jest.fn((ms: number) => gate.recordOverload(ms));
    const { socket, opening } = openBudgetSocket({ onOverload });
    socket.onopen?.();
    const dm = await opening;
    const dropped = jest.fn();
    dm.onDropped = dropped;
    const sending = dm
      .send(CONV, 'unique-cipher', 3, 'unique-nonce')
      .catch(error => error);
    const subscribing = dm.subscribe(CONV).catch(error => error);
    socket.frame({
      type: 'error',
      data: {
        code: 'ws_rate_limited',
        event_class: 'content',
        retry_after_ms: 30000,
        message: 'private server text',
        extra: 'must be discarded',
      },
    });
    for (const error of await Promise.all([sending, subscribing])) {
      expect(error).toBeInstanceOf(WsRateLimitedError);
      expect(error).toMatchObject({
        eventClass: 'content',
        retryAfterMs: 30000,
      });
      expect(String(error)).not.toContain('private server text');
      expect(error).not.toHaveProperty('extra');
    }
    expect(jest.getTimerCount()).toBe(0);
    expect(socket.closeCount).toBe(0);
    expect(dropped).not.toHaveBeenCalled();
    expect(onOverload).not.toHaveBeenCalled();
    expect(() => gate.assertCanOpen()).not.toThrow();
    jest.advanceTimersByTime(30000);
    expect(socket.sent).toHaveLength(2);
    // A new explicit action is allowed; the advisory creates no operation cooldown.
    const manual = dm.send(CONV, 'new-cipher', 3, 'manual-nonce');
    socket.ack('manual-nonce');
    await expect(manual).resolves.toEqual({
      id: 'budget-ack',
      attachments: [],
    });
    expect(socket.sent).toHaveLength(3);
    dm.close();
  });

  it.each([
    { message: 'private legacy prose' },
    { code: 'other', event_class: 'typing', retry_after_ms: 100 },
    { event_class: 'typing', retry_after_ms: 100 },
  ])(
    'does not promote a legacy/complete-pair error to a budget advisory (%#)',
    async data => {
      const { socket, opening } = openBudgetSocket();
      socket.onopen?.();
      const dm = await opening;
      const pending = dm.nextMessage(CONV, PEER).catch(error => error);
      socket.frame({ type: 'error', data });
      const error = await pending;
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(WsRateLimitedError);
      expect(error.message).toBe('Server error frame');
      expect(socket.sent).toEqual([]);
      expect(jest.getTimerCount()).toBe(0);
      dm.close();
    },
  );
});
