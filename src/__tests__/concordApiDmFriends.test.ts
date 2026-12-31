import {
  ApiError,
  ConcordApi,
  DmRefreshCancelled,
  type Fetch,
  parseDmConversation,
} from '../core/ConcordApi';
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

const ORIGIN = 'https://api.example.test';
const BASE = `${ORIGIN}/api/v1`;
const MACHINE_ID = '00000000-0000-4000-8000-000000000002';
const SELF_ID = '11111111-1111-4111-8111-111111111111';
const PEER_ID = '22222222-2222-4222-8222-222222222222';
const CONV_ID = '33333333-3333-4333-8333-333333333333';
const REQ_ID = '44444444-4444-4444-8444-444444444444';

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

function requestHeaders(
  headers: RequestInit['headers'],
): Record<string, string> {
  if (!headers) return {};
  if (headers instanceof Headers) return Object.fromEntries(headers.entries());
  if (Array.isArray(headers)) return Object.fromEntries(headers);
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key, String(value)]),
  );
}

function makeApi(queue: QueuedResponse[]) {
  const calls: {
    url: string;
    method: string;
    body: unknown;
    headers: Record<string, string>;
  }[] = [];
  let idx = 0;
  const fetchImpl: Fetch = jest.fn(async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    const rawBody = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: rawBody ? JSON.parse(rawBody) : undefined,
      headers: requestHeaders(init?.headers),
    });
    const next = queue[idx++];
    if (!next) throw new Error(`Unexpected fetch #${idx}: ${url}`);
    return makeResponse(next);
  }) as unknown as Fetch;

  return { api: new ConcordApi(ORIGIN, MACHINE_ID, fetchImpl), calls };
}

const LOGIN_OK: QueuedResponse = {
  status: 200,
  body: {
    user: { id: SELF_ID, email: 'alice@example.test' },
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

function rawConv(overrides: Record<string, unknown> = {}) {
  return {
    id: CONV_ID,
    is_group: true,
    is_personal: false,
    name: 'Team',
    icon_url: '/api/v1/media/dm-icons/icon.png',
    created_by: SELF_ID,
    participants: [
      {
        user_id: SELF_ID,
        username: 'alice',
        display_name: 'Alice',
        avatar_url: 'https://cdn.example.test/a.png',
        role: 'admin',
      },
      {
        user_id: PEER_ID,
        username: 'bob',
        role: 'member',
      },
      'malformed-participant',
      { username: 'missing-id' },
    ],
    last_message: {
      content: 'cipher',
      user_id: PEER_ID,
      username: 'bob',
      created_at: '2026-01-01T00:00:00Z',
      key_version: 3,
      attachment_type: 'image',
      attachment_mime: 'image/png',
    },
    unread_count: -5,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('ConcordApi DM and Friends methods', () => {
  it('parseDmConversation sanitizes URLs, filters invalid participants, and validates key_version', () => {
    const parsed = parseDmConversation(
      rawConv({
        icon_url: 'http://insecure.example.test/icon.png',
        participants: [
          {
            user_id: PEER_ID,
            username: 'bob',
            avatar_url: '/api/v1/media/bob.png',
            role: 'invalid',
          },
        ],
        last_message: {
          content: 'c',
          user_id: PEER_ID,
          created_at: '2026-01-01T00:00:00Z',
          key_version: 0,
        },
      }),
      ORIGIN,
    );
    expect(parsed.iconUrl).toBeUndefined();
    expect(parsed.participants[0].avatarUrl).toBe(`${BASE}/media/bob.png`);
    expect(parsed.participants[0].role).toBeUndefined();
    expect(parsed.lastMessage?.keyVersion).toBeUndefined();
    expect(parsed.unreadCount).toBe(0);

    const noLast = parseDmConversation(
      rawConv({ last_message: { content: 123 } }),
      ORIGIN,
    );
    expect(noLast.lastMessage).toBeNull();
  });

  it('coalesces the credential-free collection capability probe', async () => {
    const { api, calls } = makeApi([
      { status: 200, body: { features: { collectionPagesV1: true } } },
    ]);

    await expect(
      Promise.all([
        api.getCollectionCapabilities(),
        api.getCollectionCapabilities(),
      ]),
    ).resolves.toEqual([
      { collectionPagesV1: true },
      { collectionPagesV1: true },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/server/capabilities`);
    expect(calls[0].headers.authorization).toBeUndefined();
  });

  it.each([
    [{ features: { collectionPagesV1: false } }, false],
    [{ features: {} }, false],
  ])(
    'treats a valid missing or false capability flag as legacy support',
    async (body, expected) => {
      const { api } = makeApi([{ status: 200, body }]);
      await expect(api.getCollectionCapabilities()).resolves.toEqual({
        collectionPagesV1: expected,
      });
    },
  );

  it('collects negotiated pages once, keeps server order, and marks deferred previews', async () => {
    const secondId = '66666666-6666-4666-8666-666666666666';
    const { api, calls } = makeApi([
      { status: 200, body: { features: { collectionPagesV1: true } } },
      {
        status: 200,
        body: {
          conversations: [
            rawConv({ id: CONV_ID, last_message_deferred: true }),
          ],
          next_cursor: 'cursor /+?=',
        },
      },
      {
        status: 200,
        body: {
          conversations: [rawConv({ id: secondId })],
          next_cursor: null,
        },
      },
    ]);

    const snapshot = await api.listDmConversationSnapshot();
    expect(snapshot.serverOrdered).toBe(true);
    expect(snapshot.conversations.map(conversation => conversation.id)).toEqual(
      [CONV_ID, secondId],
    );
    expect(snapshot.conversations[0].lastMessageDeferred).toBe(true);
    expect(calls.slice(1).map(call => call.url)).toEqual([
      `${BASE}/dm/conversations?page=v1`,
      `${BASE}/dm/conversations?page=v1&cursor=cursor%20%2F%2B%3F%3D`,
    ]);
  });

  it('rejects a repeated negotiated cursor without publishing a partial DM snapshot', async () => {
    const { api } = makeApi([
      { status: 200, body: { features: { collectionPagesV1: true } } },
      {
        status: 200,
        body: { conversations: [rawConv()], next_cursor: 'again' },
      },
      {
        status: 200,
        body: {
          conversations: [
            rawConv({ id: '66666666-6666-4666-8666-666666666666' }),
          ],
          next_cursor: 'again',
        },
      },
    ]);

    await expect(api.listDmConversationSnapshot()).rejects.toThrow(
      /cursor|continuation|progress/i,
    );
  });
  it('retries one transient negotiated page and restarts only an invalid continuation', async () => {
    const { api, calls } = makeApi([
      { status: 200, body: { features: { collectionPagesV1: true } } },
      {
        status: 429,
        body: { code: 'RATE_LIMITED' },
        headers: { 'retry-after': '0' },
      },
      {
        status: 200,
        body: { conversations: [rawConv()], next_cursor: 'next' },
      },
      { status: 400, body: { code: 'invalid_page' } },
      { status: 200, body: { conversations: [rawConv()], next_cursor: null } },
    ]);

    const snapshot = await api.listDmConversationSnapshot();
    expect(snapshot.conversations).toHaveLength(1);
    expect(calls.slice(1).map(call => call.url)).toEqual([
      `${BASE}/dm/conversations?page=v1`,
      `${BASE}/dm/conversations?page=v1`,
      `${BASE}/dm/conversations?page=v1&cursor=next`,
      `${BASE}/dm/conversations?page=v1`,
    ]);
  });

  it('does not restart after invalid_page on the first page', async () => {
    const { api, calls } = makeApi([
      { status: 200, body: { features: { collectionPagesV1: true } } },
      { status: 400, body: { code: 'invalid_page' } },
    ]);
    await expect(api.listDmConversationSnapshot()).rejects.toMatchObject({
      status: 400,
      code: 'invalid_page',
    });
    expect(calls).toHaveLength(2);
  });

  it('keeps selected people separate from a one-shot reaction write', async () => {
    const emoji = '❤️';
    const { api, calls } = makeApi([
      { status: 200, body: { users: [], next_cursor: null } },
      { status: 409, body: { code: 'collection_limit', limit: 20 } },
    ]);
    await expect(
      api.getMessageReactionUsers(REQ_ID, emoji, 'a+b'),
    ).resolves.toEqual({
      users: [],
      nextCursor: null,
    });
    await expect(
      api.toggleMessageReaction(REQ_ID, emoji),
    ).rejects.toMatchObject({
      status: 409,
      code: 'collection_limit',
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      url: `${BASE}/messages/${REQ_ID}/reactions?page=v1&view=users&emoji=${encodeURIComponent(emoji)}&cursor=a%2Bb`,
      method: 'GET',
    });
    expect(calls[1]).toMatchObject({
      url: `${BASE}/messages/${REQ_ID}/reactions?reaction_summary=v1`,
      method: 'PUT',
      body: { emoji },
    });
  });

  it('rejects a whitespace continuation cursor before requesting another page', async () => {
    const { api, calls } = makeApi([
      { status: 200, body: { features: { collectionPagesV1: true } } },
      { status: 200, body: { conversations: [rawConv()], next_cursor: '  ' } },
    ]);

    await expect(api.listDmConversationSnapshot()).rejects.toThrow(/cursor/i);
    expect(calls).toHaveLength(2);
  });
  it('lists, gets, opens, creates, renames, hides, unhides, and deletes conversations', async () => {
    const { api, calls } = makeApi([
      LOGIN_OK,
      { status: 200, body: { features: { collectionPagesV1: false } } },
      { status: 200, body: { conversations: [rawConv()] } },
      { status: 200, body: { conversation: rawConv() } },
      { status: 200, body: { conversation: rawConv({ is_group: false }) } },
      { status: 200, body: { conversation: rawConv({ is_personal: true }) } },
      { status: 200, body: { conversation: rawConv() } },
      { status: 200, body: {} },
      { status: 200, body: { conversation: rawConv() } },
      { status: 200, body: {} },
      { status: 200, body: {} },
      { status: 200, body: {} },
      { status: 200, body: {} },
    ]);
    await api.login(signInFields('alice@example.test'));

    expect(await api.listDmConversations()).toHaveLength(1);
    expect((await api.getDmConversation(CONV_ID)).id).toBe(CONV_ID);
    expect((await api.openDmConversation(PEER_ID)).isGroup).toBe(false);
    expect((await api.openPersonalThread()).isPersonal).toBe(true);
    await api.createGroupDm([PEER_ID, PEER_ID], `  ${'a'.repeat(120)}  `);
    await api.updateGroupDm(CONV_ID, '  New Name  ');
    await api.addGroupMember(CONV_ID, PEER_ID);
    await api.updateGroupMemberRole(CONV_ID, PEER_ID, 'admin');
    await api.hideDmConversation(CONV_ID);
    await api.unhideDmConversation(CONV_ID);
    await api.deleteGroupDm(CONV_ID);

    expect(calls[6].body).toEqual({
      user_ids: [PEER_ID],
      name: 'a'.repeat(100),
    });
    expect(calls[7].body).toEqual({ name: 'New Name' });

    await expect(api.createGroupDm([])).rejects.toThrow('1 to 9');
    await expect(api.getDmConversation('../bad')).rejects.toThrow(
      'Invalid conversation id',
    );
  });

  it('removeGroupMember handles 200, confirmed 503 peer removal, 503 self-leave 404, and unconfirmed 503 rethrow', async () => {
    const { api } = makeApi([
      LOGIN_OK,
      { status: 200, body: {} },
      // 503 peer removal confirmed gone via getDmConversation
      { status: 503, body: { code: 'PRESENCE_LAG' } },
      {
        status: 200,
        body: {
          conversation: rawConv({
            participants: [{ user_id: SELF_ID, username: 'alice' }],
          }),
        },
      },
      // 503 self-leave confirmed via 404
      { status: 503, body: { code: 'PRESENCE_LAG' } },
      { status: 404, body: { code: 'NOT_FOUND' } },
      // 503 still present -> rethrow
      { status: 503, body: { code: 'OUTAGE' } },
      { status: 200, body: { conversation: rawConv() } },
    ]);
    await api.login(signInFields('alice@example.test'));

    await api.removeGroupMember(CONV_ID, PEER_ID);
    await api.removeGroupMember(CONV_ID, PEER_ID);
    await api.removeGroupMember(CONV_ID, SELF_ID);
    await expect(api.removeGroupMember(CONV_ID, PEER_ID)).rejects.toThrow(
      ApiError,
    );
  });

  it('dmIconSource validates UUID and returns authenticated source', async () => {
    const { api } = makeApi([LOGIN_OK]);
    await api.login(signInFields('alice@example.test'));

    expect(await api.dmIconSource('not-a-uuid')).toBeNull();
    const src = await api.dmIconSource(CONV_ID);
    expect(src?.uri).toBe(`${BASE}/media/dm-icons/${CONV_ID}`);
    expect(src?.headers.Authorization).toBe('Bearer tok-1');
  });

  it('searches users and manages friends/requests/blocks with UUID checks', async () => {
    const { api, calls } = makeApi([
      LOGIN_OK,
      {
        status: 200,
        body: {
          users: [
            { id: PEER_ID, username: 'bob', avatar_url: '/api/v1/media/b.png' },
            'bad',
          ],
        },
      },
      {
        status: 200,
        body: {
          friends: [{ id: 'f-1', user_id: PEER_ID, username: 'bob' }, null],
        },
      },
      {
        status: 200,
        body: {
          requests: [
            {
              id: REQ_ID,
              direction: 'sent',
              from_user_id: SELF_ID,
              from_username: 'alice',
              to_user_id: PEER_ID,
              to_username: 'bob',
              created_at: '2026-01-01T00:00:00Z',
            },
            {
              id: '55555555-5555-4555-8555-555555555555',
              direction: 'received',
              from_user_id: PEER_ID,
              from_username: 'bob',
              created_at: '2026-01-01T00:00:00Z',
            },
          ],
        },
      },
      { status: 200, body: { id: REQ_ID, status: 'pending', created_at: 't' } },
      {
        status: 200,
        body: { id: REQ_ID, status: 'accepted', created_at: 't' },
      },
      { status: 200, body: {} },
      { status: 200, body: {} },
      { status: 200, body: {} },
    ]);
    await api.login(signInFields('alice@example.test'));

    expect(await api.searchUsers('   ')).toEqual([]);
    const hits = await api.searchUsers(' bob ');
    expect(hits[0].avatarUrl).toBe(`${BASE}/media/b.png`);

    expect(await api.listFriends()).toHaveLength(1);
    const reqs = await api.listFriendRequests();
    expect(reqs.outgoing).toHaveLength(1);
    expect(reqs.incoming).toHaveLength(1);

    await api.sendFriendRequest({ username: ' bob ' });
    await api.sendFriendRequest({ userId: PEER_ID });
    expect(calls[4].body).toEqual({ username: 'bob' });
    expect(calls[5].body).toEqual({ user_id: PEER_ID });

    await api.respondFriendRequest(REQ_ID, 'accept');
    await api.removeFriend(PEER_ID);
    await api.blockUser(PEER_ID);

    await expect(api.respondFriendRequest('bad', 'accept')).rejects.toThrow(
      'Invalid friend request id',
    );
    await expect(api.removeFriend('bad')).rejects.toThrow('Invalid user id');
    await expect(api.blockUser('bad')).rejects.toThrow('Invalid user id');
  });

  it('keeps capability discovery credential-free after login and handles absence or malformed data', async () => {
    const { api, calls } = makeApi([
      LOGIN_OK,
      { status: 404, body: { code: 'not_found' } },
    ]);
    await api.login(signInFields('alice@example.test'));
    await expect(api.getCollectionCapabilities()).resolves.toEqual({
      collectionPagesV1: false,
    });
    expect(calls[1].headers.Authorization).toBeUndefined();
    expect(calls[1].headers['X-Session-ID']).toBeUndefined();
    expect(calls[1].headers['X-Machine-Id']).toBeUndefined();

    const malformed = makeApi([{ status: 200, body: { features: [] } }]);
    await expect(malformed.api.getCollectionCapabilities()).rejects.toThrow(
      TypeError,
    );

    const throttled = makeApi([
      { status: 429, body: { code: 'rate_limited' } },
    ]);
    await expect(
      throttled.api.getCollectionCapabilities(),
    ).rejects.toMatchObject({
      status: 429,
      code: 'rate_limited',
    });
  });

  it('rejects stale collection results after a capability reset', async () => {
    let resolvePage: ((response: Response) => void) | undefined;
    let requestCount = 0;
    const fetchImpl: Fetch = jest.fn(async () => {
      requestCount += 1;
      if (requestCount === 1) {
        return makeResponse({
          status: 200,
          body: { features: { collectionPagesV1: false } },
        });
      }
      return new Promise<Response>(resolve => {
        resolvePage = resolve;
      });
    }) as unknown as Fetch;
    const api = new ConcordApi(ORIGIN, MACHINE_ID, fetchImpl);
    const pending = api.listDmConversationSnapshot();
    await new Promise<void>(resolve => setTimeout(() => resolve(), 0));
    if (!resolvePage) throw new Error('DM request did not start');
    api.invalidateCollectionCapabilities();
    resolvePage(
      makeResponse({ status: 200, body: { conversations: [rawConv()] } }),
    );
    await expect(pending).rejects.toThrow('DM conversation scope changed');
  });

  it('returns bounded reaction pages and validates reaction response shapes', async () => {
    const { api, calls } = makeApi([
      {
        status: 200,
        body: {
          reactions: [
            {
              emoji: 'custom:one',
              count: 2,
              me: true,
              custom_emoji: { id: 'one', name: 'one', is_animated: false },
            },
          ],
          next_cursor: 'symbols+1',
        },
      },
      {
        status: 200,
        body: {
          action: 'added',
          reaction: { emoji: '👍', count: 1, me: true },
        },
      },
      { status: 200, body: { reactions: [], next_cursor: ' ' } },
    ]);

    await expect(api.getMessageReactionPage(REQ_ID)).resolves.toEqual({
      reactions: [
        {
          emoji: 'custom:one',
          count: 2,
          me: true,
          users: undefined,
          custom_emoji: { id: 'one', name: 'one', is_animated: false },
        },
      ],
      nextCursor: 'symbols+1',
    });
    await expect(api.toggleMessageReaction(REQ_ID, '👍')).resolves.toEqual({
      action: 'added',
      reaction: {
        emoji: '👍',
        count: 1,
        me: true,
        users: undefined,
        custom_emoji: undefined,
      },
    });
    await expect(api.getMessageReactionPage(REQ_ID)).rejects.toThrow(TypeError);
    expect(calls.map(call => call.method)).toEqual(['GET', 'PUT', 'GET']);
  });

  it('uses Retry-After as a bounded collection cooldown', async () => {
    const { api } = makeApi([
      { status: 200, body: { features: { collectionPagesV1: false } } },
      {
        status: 429,
        body: { code: 'rate_limited' },
        headers: { 'retry-after': '61' },
      },
    ]);
    await expect(api.listDmConversationSnapshot()).rejects.toThrow(
      'Please retry later.',
    );
  });

  it('propagates discovery cancellation and rejects malformed capability JSON', async () => {
    const controller = new AbortController();
    controller.abort();
    const abortedFetch: Fetch = jest.fn(async () => {
      throw new Error('aborted');
    }) as unknown as Fetch;
    const aborted = new ConcordApi(ORIGIN, MACHINE_ID, abortedFetch);
    await expect(
      aborted.getCollectionCapabilities(controller.signal),
    ).rejects.toThrow('aborted');

    const malformedFetch: Fetch = jest.fn(async () => {
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => {
          throw new SyntaxError('invalid JSON');
        },
      } as unknown as Response;
    }) as unknown as Fetch;
    const malformed = new ConcordApi(ORIGIN, MACHINE_ID, malformedFetch);
    await expect(malformed.getCollectionCapabilities()).rejects.toThrow(
      TypeError,
    );
  });

  it('parses selected reaction people and rejects ambiguous mutations', async () => {
    const { api } = makeApi([
      {
        status: 200,
        body: {
          users: [{ user_id: PEER_ID, username: 'bob', display_name: 'Bob' }],
          next_cursor: null,
        },
      },
      { status: 200, body: { action: 'unknown' } },
    ]);
    await expect(api.getMessageReactionUsers(REQ_ID, '👍')).resolves.toEqual({
      users: [{ user_id: PEER_ID, username: 'bob', display_name: 'Bob' }],
      nextCursor: null,
    });
    await expect(api.toggleMessageReaction(REQ_ID, '👍')).rejects.toThrow(
      'Invalid reaction mutation response',
    );
  });
});

describe('bounded DM collection reads', () => {
  function pages(count: number) {
    return [
      { status: 200, body: { features: { collectionPagesV1: true } } },
      ...Array.from({ length: count }, (_, i) => ({
        status: 200,
        body: {
          conversations: [rawConv({ id: String(i + 1) })],
          next_cursor: i + 1 < count ? 'page-' + (i + 2) : null,
        },
      })),
    ];
  }

  it.each(['empty', 'html'])(
    'uses legacy DMs for an %s capability 404 without parsing it',
    async kind => {
      const json = jest.fn().mockRejectedValue(new SyntaxError(kind));
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce({ status: 404, ok: false, json })
        .mockResolvedValueOnce(
          makeResponse({ status: 200, body: { conversations: [rawConv()] } }),
        );
      const api = new ConcordApi(ORIGIN, MACHINE_ID, fetchImpl);
      const result = await api.listDmConversationSnapshot();
      expect(result.serverOrdered).toBe(false);
      expect(result.conversations).toHaveLength(1);
      expect(fetchImpl.mock.calls[1][0]).toBe(BASE + '/dm/conversations');
      expect(json).not.toHaveBeenCalled();
    },
  );

  it('finishes on the last automatic page without prompting', async () => {
    const { api } = makeApi(pages(4));
    const show = jest.fn();
    api.setDmPagePrompt(show);
    await expect(api.listDmConversations()).resolves.toHaveLength(4);
    expect(show).not.toHaveBeenCalled();
  });

  it('requires explicit continuation at each burst, sharing one staged walk and its cursor', async () => {
    const { api, calls } = makeApi(pages(9));
    const show = jest.fn();
    api.setDmPagePrompt(show);
    const pending = api.listDmConversations();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(calls).toHaveLength(5);
    const shared = api.listDmConversationSnapshot();
    show.mock.calls[0][0].answer(true);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(show.mock.calls[1][0]).toBeNull();
    expect(calls).toHaveLength(9);
    expect(calls[5].url).toBe(BASE + '/dm/conversations?page=v1&cursor=page-5');
    show.mock.calls[0][0].answer(true);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(calls).toHaveLength(9);
    show.mock.calls[2][0].answer(true);
    const rows = await pending;
    expect(rows.map(row => row.id)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
    ]);
    expect((await shared).conversations).toBe(rows);
    expect(calls).toHaveLength(10);
    expect(show).toHaveBeenLastCalledWith(null);
  });

  it('does not use an invalid continuation restart to reset the automatic budget', async () => {
    const [probe, first] = pages(2);
    const { api, calls } = makeApi([
      probe,
      first,
      { status: 400, body: { code: 'invalid_page' } },
      ...pages(3).slice(1),
    ]);
    const show = jest.fn();
    api.setDmPagePrompt(show);
    const pending = api.listDmConversations();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(calls).toHaveLength(5);
    show.mock.calls[0][0].answer(true);
    await expect(pending).resolves.toHaveLength(3);
    expect(calls).toHaveLength(6);
  });

  it.each(['cancel', 'abort', 'detach', 'reconnect', 'login'])(
    'settles a paused refresh on %s and ignores a stale answer',
    async reason => {
      const { api, calls } = makeApi([...pages(5).slice(0, 5), LOGIN_OK]);
      const abort = new AbortController();
      const show = jest.fn();
      const detach = api.setDmPagePrompt(show);
      const pending = api.listDmConversations(abort.signal);
      await new Promise<void>(resolve => setImmediate(resolve));
      const prompt = show.mock.calls[0][0];
      if (reason === 'cancel') prompt.answer(false);
      if (reason === 'abort') abort.abort();
      if (reason === 'detach') detach();
      if (reason === 'reconnect') api.invalidateCollectionCapabilities();
      if (reason === 'login')
        await api.login(signInFields('alice@example.test'));
      await expect(pending).rejects.toThrow(
        reason === 'reconnect' || reason === 'login'
          ? /scope changed/
          : DmRefreshCancelled,
      );
      prompt.answer(true);
      expect(
        calls.filter(call => call.url.includes('/dm/conversations')),
      ).toHaveLength(4);
    },
  );

  it('fails closed if no messages tab is present to authorize another burst', async () => {
    const { api, calls } = makeApi(pages(5));
    await expect(api.listDmConversations()).rejects.toThrow(DmRefreshCancelled);
    expect(calls).toHaveLength(5);
  });

  it.each([
    { conversations: [], next_cursor: 'advancing-without-a-row' },
    {
      conversations: Array.from({ length: 101 }, (_, i) => ({ id: String(i) })),
      next_cursor: null,
    },
    {
      conversations: [{ id: 'one', name: '🍨'.repeat(65536) }],
      next_cursor: null,
    },
  ])(
    'refuses an oversized or non-progressing page before staging it ($#)',
    async body => {
      const { api, calls } = makeApi([pages(1)[0], { status: 200, body }]);
      await expect(api.listDmConversations()).rejects.toThrow(
        'Invalid DM conversations page',
      );
      expect(calls).toHaveLength(2);
    },
  );
});
