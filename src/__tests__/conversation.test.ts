import {
  ApiError,
  ConcordApi,
  type Attachment,
  type DmEncrypted,
} from '../core/ConcordApi';
import {
  DmSocket,
  type DmMessage,
  type DmReactionEvent,
  type DmSocketOpenOptions,
  type SocketLike,
} from '../core/DmSocket';
import { WsReconnectCooldownError } from '../core/wsEventBudget';
import { Conversation } from '../state/conversation';
import type { KeyHandle } from '../ConcordCrypto';

// Fake crypto: a key handle is "K<version>", ciphertext is "<version>:<plaintext>".
jest.mock('../ConcordCrypto', () => ({
  unwrapChannelKey: jest.fn(async (wrapped: string) => `K${wrapped}`),
  decryptMessage: jest.fn(async (ct: string, key: string) => {
    const [v, ...rest] = ct.split(':');
    if (`Kw${v}` !== key) throw new Error('auth');
    return rest.join(':');
  }),
  encryptMessage: jest.fn(
    async (pt: string, key: string) => `${key.slice(2)}:${pt}`,
  ),
  releaseKey: jest.fn(async () => {}),
  downloadAttachment: jest.fn(async () => ({
    id: 'F',
    mimeType: 'image/png',
    keyVersion: '1',
  })),
  decryptAttachment: jest.fn(async (id: string, key: string, ext: string) => ({
    uri: `file:///c/${id}.${ext}#${key}`,
    size: 12,
  })),
}));
const crypto = jest.requireMock('../ConcordCrypto') as Record<
  string,
  jest.Mock
>;

const ME = 'me';
const PEER = 'peer';
const row = (
  id: string,
  content: string,
  keyVersion = 1,
  userId = PEER,
): DmEncrypted => ({
  id,
  userId,
  sender: 'Peer',
  content,
  keyVersion,
  createdAt: 't',
  attachments: [] as Attachment[],
});

// Caller seam fake: pure gate grammar/lifetime vectors live in wsEventBudget.test.
function reconnectGate() {
  let now = 0;
  let retryNotBefore = 0;
  const gate = {
    active: true,
    assertCanOpen: jest.fn(() => {
      if (!gate.active) throw new Error('retired owner');
      if (now < retryNotBefore) throw new Error('reconnect cooldown');
    }),
    recordOverload: jest.fn((delay: number) => {
      if (gate.active) retryNotBefore = Math.max(retryNotBefore, now + delay);
    }),
    retire: jest.fn(() => {
      gate.active = false;
    }),
    advance: (ms: number) => {
      now += ms;
    },
  };
  return gate;
}

function setup(history = [row('m1', '1:hi'), row('m2', '2:rotated', 2)]) {
  const gate = reconnectGate();
  const api = {
    wsReconnect: gate,
    getCollectionCapabilities: jest.fn(async () => ({
      collectionPagesV1: true,
    })),
    toggleMessageReaction: jest.fn(),
    getMessageReactionPage: jest.fn(),
    dmHistory: jest.fn(async () => history),
    dmKey: jest.fn(async (_id: string, version?: number) => ({
      wrappedKey: `w${version ?? 2}`,
      keyVersion: version ?? 2,
    })),
    markDmRead: jest.fn(async () => {}),
    attachmentRequest: jest.fn(async (id: string) => ({
      url: `https://x/media/attachments/${id}`,
      headers: { Authorization: 'Bearer t' },
    })),
    wsTicket: jest.fn(async () => 'tkt'),
    wsUrl: (t: string) => `wss://x/ws?ticket=${t}`,
  };
  const socket = {
    onMessage: null as ((m: DmMessage) => void) | null,
    onReaction: null as DmSocket['onReaction'],
    onMessageDeleted: null as DmSocket['onMessageDeleted'],
    onDropped: null as (() => void) | null,
    subscribe: jest.fn(async () => {}),
    send: jest.fn(async () => ({ id: 'sent-1', attachments: [] as Attachment[] })),
    close: jest.fn(),
  };
  const openSocket = jest.fn(
    async (_url: string, _options?: unknown) => socket as unknown as DmSocket,
  );
  const conv = new Conversation(
    api as unknown as ConcordApi,
    'ID' as KeyHandle,
    'c1',
    ME,
    openSocket,
  );
  const changes = jest.fn();
  conv.onChange = changes;
  return { api, gate, socket, openSocket, conv, changes };
}

const flush = () => new Promise(setImmediate);

beforeEach(() => jest.clearAllMocks());

test('decrypts history under each message epoch and follows live', async () => {
  const { api, socket, openSocket, conv, changes } = setup();
  await conv.start();
  expect(conv.lines.map(l => l.text)).toEqual(['hi', 'rotated']);
  expect(api.dmKey).toHaveBeenCalledWith('c1', 1);
  expect(api.dmKey).toHaveBeenCalledWith('c1', 2);
  expect(crypto.unwrapChannelKey).toHaveBeenCalledWith('w1', 'ID');
  expect(api.markDmRead).toHaveBeenCalledWith('c1');
  expect(openSocket).toHaveBeenCalledWith(
    'wss://x/ws?ticket=tkt',
    expect.objectContaining({
      isCurrent: expect.any(Function),
      onOverload: expect.any(Function),
      signal: expect.any(Object),
    }),
  );
  expect(socket.subscribe).toHaveBeenCalledWith('c1');

  socket.onMessage?.({
    id: 'm3',
    conversationId: 'c1',
    userId: PEER,
    content: '1:again',
    keyVersion: 1,
  });
  socket.onMessage?.({
    id: 'x',
    conversationId: 'other',
    userId: PEER,
    content: '1:no',
    keyVersion: 1,
  });
  await flush();
  expect(conv.lines.map(l => l.text)).toEqual(['hi', 'rotated', 'again']);
  // One key fetch per epoch, however many messages use it.
  expect(api.dmKey).toHaveBeenCalledTimes(2);
  expect(changes).toHaveBeenCalled();
});

test('applies same-conversation reaction summaries without adopting another actor as me', async () => {
  const { conv, socket } = setup([
    {
      ...row('m1', '1:hi'),
      reactions: [{ emoji: '👍', count: 2, me: true }],
      reactionsNextCursor: null,
    },
  ]);
  await conv.start();

  socket.onReaction?.({
    conversationId: 'c1',
    messageId: 'm1',
    emoji: '👍',
    userId: PEER,
    action: 'added',
    reaction: { emoji: '👍', count: 3, me: false },
  });
  socket.onReaction?.({
    conversationId: 'other',
    messageId: 'm1',
    emoji: '👍',
    userId: ME,
    action: 'removed',
    reaction: { emoji: '👍', count: 2, me: false },
  });

  expect(conv.lines[0].reactions).toEqual([
    expect.objectContaining({ emoji: '👍', count: 3, me: true }),
  ]);
});

test('serializes repeated reaction taps and adopts the viewer-specific mutation summary', async () => {
  const { api, conv } = setup([
    { ...row('m1', '1:hi'), reactions: [{ emoji: '👍', count: 1, me: false }] },
  ]);
  const toggle = api.toggleMessageReaction.mockResolvedValue({
    action: 'added',
    reaction: { emoji: '👍', count: 2, me: true },
  });
  await conv.start();

  await Promise.all([
    conv.toggleReaction('m1', '👍'),
    conv.toggleReaction('m1', '👍'),
  ]);

  expect(toggle).toHaveBeenCalledTimes(1);
  expect(toggle).toHaveBeenCalledWith('m1', '👍');
  expect(conv.lines[0].reactions).toEqual([
    expect.objectContaining({ emoji: '👍', count: 2, me: true }),
  ]);
});

const reactionEvent = (
  patch: Partial<DmReactionEvent> = {},
): DmReactionEvent => ({
  conversationId: 'c1',
  messageId: 'm1',
  emoji: '👍',
  userId: PEER,
  action: 'added',
  reaction: { emoji: '👍', count: 3, me: true },
  ...patch,
});

const page = {
  reactions: [{ emoji: '👍', count: 4, me: false }],
  nextCursor: 'next-page',
};

test('off-page peer counts stay behind the cursor until our selection is known', async () => {
  const { api, conv, socket, changes } = setup();
  const visible = { emoji: '🐶', count: 2, me: true };
  api.dmHistory.mockImplementationOnce(async () => {
    socket.onReaction?.(reactionEvent());
    return [
      {
        ...row('m1', '1:hi'),
        reactions: [visible],
        reactionsNextCursor: page.nextCursor,
      },
    ];
  });
  await conv.start();
  changes.mockClear();
  socket.onReaction?.(reactionEvent());
  expect(changes).not.toHaveBeenCalled();
  expect(api.getMessageReactionPage).not.toHaveBeenCalled();
  expect(conv.lines[0]).toMatchObject({
    reactions: [visible],
    reactionsNextCursor: page.nextCursor,
  });

  socket.onReaction?.(reactionEvent({ userId: ME }));
  socket.onReaction?.(
    reactionEvent({ reaction: { emoji: '👍', count: 4, me: false } }),
  );
  expect(conv.lines[0].reactions).toEqual([
    visible,
    { emoji: '👍', count: 4, me: true },
  ]);
  socket.onReaction?.(reactionEvent({ action: 'removed', reaction: null }));
  expect(conv.lines[0].reactions).toEqual([visible]);
  expect(conv.lines[0].reactionsNextCursor).toBe(page.nextCursor);
});

test.each(['added', 'removed'] as const)(
  'preserves a pending self %s on a visible chip when a newer peer count arrives',
  async action => {
    const me = action === 'added';
    const stale = { emoji: '👍', count: 2, me: !me };
    const { api, conv, socket } = setup([
      { ...row('m1', '1:hi'), reactions: [stale] },
    ]);
    api.getMessageReactionPage.mockResolvedValue({
      reactions: [stale],
      nextCursor: null,
    });
    await conv.start();
    socket.onReaction?.(
      reactionEvent({ userId: ME, action, reaction: undefined }),
    );
    socket.onReaction?.(
      reactionEvent({ reaction: { emoji: '👍', count: 5, me: !me } }),
    );
    await flush();
    expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
    expect(conv.lines[0].reactions).toEqual([{ emoji: '👍', count: 5, me }]);
  },
);

test('a peer count after reconciliation keeps the refreshed viewer state', async () => {
  const { api, conv, socket } = setup();
  api.getMessageReactionPage.mockResolvedValue(page);
  await conv.start();
  socket.onReaction?.(reactionEvent({ userId: ME, reaction: undefined }));
  await flush();
  socket.onReaction?.(reactionEvent());
  expect(conv.lines[0].reactions).toEqual([
    { emoji: '👍', count: 3, me: false },
  ]);
});

test('an off-page peer count does not discard a pending viewer-specific summary', async () => {
  const { api, conv, socket } = setup([
    {
      ...row('m1', '1:hi'),
      reactions: [],
      reactionsNextCursor: page.nextCursor,
    },
  ]);
  const selected = { emoji: '👍', count: 3, me: true };
  api.getMessageReactionPage.mockResolvedValue({
    reactions: [selected],
    nextCursor: null,
  });
  await conv.start();
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  socket.onReaction?.(
    reactionEvent({ reaction: { emoji: '👍', count: 5, me: false } }),
  );
  await flush();
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
  expect(conv.lines[0]).toMatchObject({
    reactions: [{ ...selected, count: 5 }],
    reactionsNextCursor: null,
  });
});

test('legacy capability hides both stored and incoming reactions and refuses writes', async () => {
  const { api, conv, socket } = setup([
    {
      ...row('m1', '1:hi'),
      reactions: page.reactions,
      reactionsNextCursor: page.nextCursor,
    },
  ]);
  api.getCollectionCapabilities.mockResolvedValue({ collectionPagesV1: false });
  await conv.start();
  expect(conv.lines[0].reactions).toBeUndefined();
  expect(conv.lines[0].reactionsNextCursor).toBeUndefined();
  expect(socket.onReaction).toBeNull();
  await expect(conv.toggleReaction('m1', '👍')).rejects.toThrow();
  expect(api.toggleMessageReaction).not.toHaveBeenCalled();
});

test('events before history preserve custom metadata, counts and the viewer selection', async () => {
  const { api, socket, conv } = setup();
  const customEmoji = { id: 'wave', name: 'wave', is_animated: true };
  api.dmHistory.mockImplementationOnce(async () => {
    socket.onReaction?.(
      reactionEvent({
        reaction: { emoji: '👍', count: 5, me: false, customEmoji },
      }),
    );
    socket.onReaction?.(reactionEvent({ messageId: 'm2', userId: ME }));
    return [
      {
        ...row('m1', '1:hi'),
        reactions: [{ emoji: '👍', count: 2, me: true }],
        reactionsNextCursor: 'next',
      },
      row('m2', '1:hello'),
    ];
  });
  await conv.start();
  expect(conv.lines[0]).toMatchObject({
    reactions: [{ emoji: '👍', count: 5, me: true, custom_emoji: customEmoji }],
    reactionsNextCursor: 'next',
  });
  expect(conv.lines[1].reactions).toEqual([
    { emoji: '👍', count: 3, me: true },
  ]);
  socket.onReaction?.(
    reactionEvent({
      messageId: 'm2',
      userId: ME,
      action: 'removed',
      reaction: { emoji: '👍', count: 2, me: true },
    }),
  );
  expect(conv.lines[1].reactions).toEqual([
    { emoji: '👍', count: 2, me: false },
  ]);
});

test.each(['added', 'removed'] as const)(
  'keeps the viewer’s %s state when a peer updates the count before history',
  async action => {
    const { api, conv, socket } = setup();
    const selected = action === 'added';
    api.dmHistory.mockImplementationOnce(async () => {
      socket.onReaction?.(reactionEvent({ userId: ME, action }));
      socket.onReaction?.(
        reactionEvent({ reaction: { emoji: '👍', count: 5, me: !selected } }),
      );
      return [
        {
          ...row('m1', '1:hi'),
          reactions: [{ emoji: '👍', count: 2, me: !selected }],
        },
      ];
    });
    await conv.start();
    expect(conv.lines[0].reactions).toEqual([
      { emoji: '👍', count: 5, me: selected },
    ]);
  },
);

test('a cleared aggregate cannot restore a pending selection when a peer adds it again', async () => {
  const { api, conv, socket } = setup();
  api.dmHistory.mockImplementationOnce(async () => {
    socket.onReaction?.(reactionEvent({ userId: ME }));
    socket.onReaction?.(reactionEvent({ action: 'removed', reaction: null }));
    socket.onReaction?.(reactionEvent());
    return [row('m1', '1:hi')];
  });
  await conv.start();
  expect(conv.lines[0].reactions).toEqual([
    { emoji: '👍', count: 3, me: false },
  ]);
});

test('deduplicates echoes and collapses only the matching symbol on zero or explicit null', async () => {
  const { socket, conv, changes } = setup();
  await conv.start();
  socket.onReaction?.(reactionEvent());
  socket.onReaction?.(reactionEvent());
  expect(conv.lines[0].reactions).toEqual([
    { emoji: '👍', count: 3, me: false },
  ]);
  socket.onReaction?.(
    reactionEvent({
      emoji: '🐶',
      reaction: { emoji: '🐶', count: 1, me: false },
    }),
  );
  socket.onReaction?.(reactionEvent({ action: 'removed', reaction: null }));
  expect(conv.lines[0].reactions).toEqual([
    { emoji: '🐶', count: 1, me: false },
  ]);
  changes.mockClear();
  socket.onReaction?.(reactionEvent({ action: 'removed', reaction: null }));
  expect(changes).not.toHaveBeenCalled();
  socket.onReaction?.(
    reactionEvent({
      emoji: '🐶',
      action: 'removed',
      reaction: { emoji: '🐶', count: 0, me: false },
    }),
  );
  expect(conv.lines[0].reactions).toEqual([]);
});

test('a deletion removes pending updates before history and prevents late rows or reactions', async () => {
  const { api, socket, conv, changes } = setup();
  const deleted = { conversationId: 'c1', messageId: 'm1' };
  api.dmHistory.mockImplementationOnce(async () => {
    socket.onReaction?.(reactionEvent());
    socket.onReaction?.(reactionEvent({ messageId: 'm2' }));
    socket.onMessageDeleted?.({
      ...deleted,
      conversationId: 'other',
      messageId: 'm2',
    });
    socket.onMessageDeleted?.(deleted);
    return [row('m1', '1:hi'), row('m2', '1:ok')];
  });
  await conv.start();
  expect(conv.lines.map(line => line.id)).toEqual(['m2']);
  expect(conv.lines[0].reactions).toHaveLength(1);
  changes.mockClear();
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  socket.onMessage?.({
    conversationId: 'c1',
    id: 'm1',
    userId: PEER,
    content: '1:hi',
    keyVersion: 1,
  });
  await flush();
  expect(changes).not.toHaveBeenCalled();
  expect(api.getMessageReactionPage).not.toHaveBeenCalled();
  await expect(conv.toggleReaction('m1', '👍')).rejects.toThrow();
  socket.onMessageDeleted?.({ ...deleted, messageId: 'm2' });
  expect(conv.lines).toHaveLength(0);
  expect(changes).toHaveBeenCalledTimes(1);
});

test('coalesces missing socket summaries and restores authoritative viewer state and cursor', async () => {
  const { api, conv, socket } = setup();
  api.getMessageReactionPage.mockResolvedValue(page);
  await conv.start();
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
  await flush();
  expect(conv.lines[0]).toMatchObject({
    reactions: page.reactions,
    reactionsNextCursor: page.nextCursor,
  });
  expect(conv.lines[1].reactions).toBeUndefined();
});

test('a newer absolute event preserves its own symbol while another missing summary reconciles', async () => {
  const { api, conv, socket } = setup();
  api.getMessageReactionPage.mockResolvedValue({
    ...page,
    reactions: [...page.reactions, { emoji: '🐶', count: 1, me: false }],
  });
  await conv.start();
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  socket.onReaction?.(
    reactionEvent({
      emoji: '🐶',
      userId: ME,
      reaction: { emoji: '🐶', count: 5, me: false },
    }),
  );
  await flush();
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
  expect(conv.lines[0]).toMatchObject({
    reactions: [...page.reactions, { emoji: '🐶', count: 5, me: true }],
    reactionsNextCursor: page.nextCursor,
  });
});

test('a newer removal of an unseen symbol prevents the outstanding page from resurrecting it', async () => {
  const { api, conv, socket } = setup();
  api.getMessageReactionPage.mockResolvedValue({
    ...page,
    reactions: [...page.reactions, { emoji: '🐶', count: 1, me: false }],
  });
  await conv.start();
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  socket.onReaction?.(
    reactionEvent({ emoji: '🐶', action: 'removed', reaction: null }),
  );
  await flush();
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
  expect(conv.lines[0].reactions).toEqual(page.reactions);
});

test('coalesces a burst of misses during a read into one follow-up without publishing the stale page', async () => {
  const { api, conv, socket, changes } = setup();
  let finish!: (p: typeof page) => void;
  api.getMessageReactionPage
    .mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(page);
  await conv.start();
  changes.mockClear();
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  socket.onReaction?.(reactionEvent({ reaction: undefined, emoji: '🐶' }));
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
  finish({ reactions: [], nextCursor: 'stale' });
  await flush();
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(2);
  expect(changes).toHaveBeenCalledTimes(1);
  expect(conv.lines[0]).toMatchObject({
    reactions: page.reactions,
    reactionsNextCursor: page.nextCursor,
  });
});

test('a failed first read still permits a queued summary refresh', async () => {
  const { api, conv, socket } = setup();
  api.getMessageReactionPage
    .mockRejectedValueOnce(new Error('read failed'))
    .mockResolvedValueOnce(page);
  await conv.start();
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  await flush();
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(2);
  expect(conv.lines[0].reactions).toEqual(page.reactions);
});

test('defers early missing summaries until the corresponding history row appears', async () => {
  const { api, conv, socket } = setup();
  api.getMessageReactionPage.mockResolvedValue(page);
  api.dmHistory.mockImplementationOnce(async () => {
    socket.onReaction?.(reactionEvent({ reaction: undefined }));
    socket.onReaction?.(reactionEvent({ reaction: undefined, emoji: '🐶' }));
    socket.onReaction?.(
      reactionEvent({ messageId: 'not-on-page', reaction: undefined }),
    );
    expect(api.getMessageReactionPage).not.toHaveBeenCalled();
    return [row('m1', '1:hi')];
  });
  await conv.start();
  await flush();
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
  expect(conv.lines[0].reactions).toEqual(page.reactions);
});

test.each([
  ['new event', false],
  ['close', false],
  ['delete', false],
  ['new event', true],
  ['close', true],
  ['delete', true],
  ['session retirement', true],
])(
  'a pending reconciliation cannot outlive %s (queued follow-up %s)',
  async (reason, queued) => {
    const { api, conv, socket, gate } = setup();
    await conv.start();
    let finish!: (p: typeof page) => void;
    api.getMessageReactionPage.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      }),
    );
    socket.onReaction?.(reactionEvent({ reaction: undefined }));
    if (queued) socket.onReaction?.(reactionEvent({ reaction: undefined }));
    if (reason === 'session retirement') gate.retire();
    if (reason === 'new event') socket.onReaction?.(reactionEvent());
    if (reason === 'close') conv.close();
    if (reason === 'delete')
      socket.onMessageDeleted?.({ conversationId: 'c1', messageId: 'm1' });
    const previous = conv.lines;
    finish(page);
    await flush();
    expect(conv.lines).toBe(previous);
    expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
    if (reason === 'new event')
      expect(conv.lines[0].reactions?.[0].count).toBe(3);
  },
);

test('an ambiguous write reconciles once, keeps the original error and permits a later intentional tap', async () => {
  const { api, conv } = setup();
  await conv.start();
  const failure = new Error('connection interrupted');
  api.toggleMessageReaction
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({ action: 'removed' });
  api.getMessageReactionPage
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new Error('read failed'));
  await expect(conv.toggleReaction('m1', '👍')).rejects.toBe(failure);
  expect(api.toggleMessageReaction).toHaveBeenCalledTimes(1);
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
  expect(conv.lines[0].reactions).toEqual(page.reactions);
  await expect(conv.toggleReaction('m1', '👍')).rejects.toThrow('read failed');
  expect(api.toggleMessageReaction).toHaveBeenCalledTimes(2);
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(2);
});

test('a refused write leaves existing reactions available without a retry or read', async () => {
  const { api, conv } = setup();
  await conv.start();
  const refused = new ApiError(409, 'collection_limit');
  api.toggleMessageReaction.mockRejectedValueOnce(refused);
  await expect(conv.toggleReaction('m1', '👍')).rejects.toBe(refused);
  expect(api.toggleMessageReaction).toHaveBeenCalledTimes(1);
  expect(api.getMessageReactionPage).not.toHaveBeenCalled();
});

test('a newer event while toggling triggers a single viewer-specific read instead of stale counts', async () => {
  const { api, conv, socket } = setup();
  await conv.start();
  api.toggleMessageReaction.mockResolvedValue({
    action: 'added',
    reaction: { emoji: '👍', count: 1, me: true },
  });
  api.getMessageReactionPage.mockResolvedValue(page);
  const tap = conv.toggleReaction('m1', '👍');
  socket.onReaction?.(reactionEvent());
  await tap;
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
  expect(conv.lines[0].reactions).toEqual(page.reactions);
});

test('deletion before a mutation reply keeps the row gone', async () => {
  const { api, conv, socket } = setup();
  await conv.start();
  api.toggleMessageReaction.mockResolvedValue({
    action: 'added',
    reaction: { emoji: '👍', count: 1, me: true },
  });
  const tap = conv.toggleReaction('m1', '👍');
  socket.onMessageDeleted?.({ conversationId: 'c1', messageId: 'm1' });
  await tap;
  expect(conv.lines.map(line => line.id)).toEqual(['m2']);
  expect(api.getMessageReactionPage).not.toHaveBeenCalled();
});

test('closing during discovery does not install reactions or subscribe', async () => {
  const { conv, api, socket } = setup();
  api.getCollectionCapabilities.mockImplementationOnce(async () => {
    conv.close();
    return { collectionPagesV1: true };
  });
  await conv.start();
  expect(socket.onReaction).toBeNull();
  expect(socket.subscribe).not.toHaveBeenCalled();
  expect(api.dmHistory).not.toHaveBeenCalled();
});

test('a live line arriving after an incomplete event triggers one scoped summary read', async () => {
  const { conv, api, socket } = setup([]);
  api.getMessageReactionPage.mockResolvedValue(page);
  await conv.start();
  socket.onReaction?.(reactionEvent({ reaction: undefined }));
  socket.onReaction?.(reactionEvent({ messageId: 'm2', reaction: undefined }));
  socket.onMessage?.({
    conversationId: 'c1',
    id: 'm1',
    userId: PEER,
    content: '1:hi',
    keyVersion: 1,
  });
  await flush();
  expect(api.getMessageReactionPage).toHaveBeenCalledTimes(1);
  expect(conv.lines[0].reactions).toEqual(page.reactions);
});

test('marks what it cannot decrypt and unwraps GIF envelopes', async () => {
  const { conv } = setup([
    row('m0', '2:legacy', 1),
    row('m1', '3:garbage', 2),
    row('m2', `2:${JSON.stringify({ text: 'look', gif_slug: 'g' })}`, 2),
    // Desktop sends a GIF alone with the text " ".
    row('m3', `2:${JSON.stringify({ text: ' ', gif_slug: 'g2' })}`, 2),
    row('m4', `2:${JSON.stringify({ gif_slug: 'g3' })}`, 2),
    row('m5', '2:{"just":"json"}', 2),
    row('m6', '2:{not json', 2),
  ]);
  await conv.start();
  expect(
    conv.lines.map(l => [l.text, !!l.unreadable, l.gifSlug ?? null]),
  ).toEqual([
    // Older clients labelled every write 1: the current key opens it.
    ['legacy', false, null],
    ['This message could not be decrypted.', true, null],
    ['look', false, 'g'],
    ['', false, 'g2'],
    ['', false, 'g3'],
    ['{"just":"json"}', false, null],
    ['{not json', false, null],
  ]);
});

test('keeps attachment details beside an empty text', async () => {
  const photo = { id: 'a1', fileType: 'photo', fileSize: 2048, mimeType: '' };
  const { conv, socket } = setup([
    { ...row('m1', '2: ', 2), attachments: [photo] },
    { ...row('m2', '2:caption', 2), attachments: [] },
    { ...row('m3', '3:lost', 2), attachments: [photo] },
  ]);
  await conv.start();
  socket.onMessage?.({
    id: 'm4',
    conversationId: 'c1',
    userId: PEER,
    content: '2: ',
    keyVersion: 2,
    attachments: [{ id: 'a2', fileType: 'file', fileSize: 5, mimeType: '' }],
  });
  await flush();
  expect(
    conv.lines.map(l => [l.text, l.attachments ?? null, !!l.unreadable]),
  ).toEqual([
    ['', [photo], false],
    ['caption', null, false],
    // The details are server metadata, so they show even when the text will not open.
    [expect.any(String), [photo], true],
    ['', [{ id: 'a2', fileType: 'file', fileSize: 5, mimeType: '' }], false],
  ]);
});

test('opens an attachment under the epoch the server names for it', async () => {
  const { api, conv } = setup();
  await conv.start();
  const file = (mimeType: string) => ({
    id: 'a1',
    fileType: 'file',
    fileSize: 12,
    mimeType,
  });
  // The epoch header picks the key; the sender's MIME type picks the extension.
  expect(await conv.openAttachment(file('image/png'), 99)).toEqual({
    uri: 'file:///c/F.png#Kw1',
    size: 12,
  });
  expect(api.attachmentRequest).toHaveBeenCalledWith('a1');
  expect(crypto.downloadAttachment).toHaveBeenCalledWith(
    'https://x/media/attachments/a1',
    { Authorization: 'Bearer t' },
    99,
  );
  // No epoch header: the current key. MIME parameters and case do not matter, an unknown
  // type is "bin", and the server's type stands in when the sender gave none.
  crypto.downloadAttachment.mockResolvedValue({
    id: 'F',
    mimeType: 'application/pdf',
    keyVersion: null,
  });
  expect(
    (await conv.openAttachment(file('Text/Plain; charset=utf-8'), 99)).uri,
  ).toBe('file:///c/F.txt#Kw2');
  expect((await conv.openAttachment(file('application/x-thing'), 99)).uri).toBe(
    'file:///c/F.bin#Kw2',
  );
  expect((await conv.openAttachment(file(''), 99)).uri).toBe(
    'file:///c/F.pdf#Kw2',
  );
  // A malformed epoch fails before anything is decrypted, as on desktop.
  crypto.decryptAttachment.mockClear();
  for (const keyVersion of ['0', '01x', '9007199254740993']) {
    crypto.downloadAttachment.mockResolvedValueOnce({
      id: 'F',
      mimeType: null,
      keyVersion,
    });
    await expect(conv.openAttachment(file(''), 99)).rejects.toThrow(
      'Unreadable attachment key epoch',
    );
  }
  expect(crypto.decryptAttachment).not.toHaveBeenCalled();
});

test('a closed conversation downloads nothing', async () => {
  const { api, conv } = setup();
  await conv.start();
  crypto.downloadAttachment.mockClear();
  conv.close();
  await expect(
    conv.openAttachment(
      { id: 'a1', fileType: 'photo', fileSize: 12, mimeType: 'image/png' },
      99,
    ),
  ).rejects.toThrow('Conversation closed');
  expect(api.attachmentRequest).not.toHaveBeenCalled();
  expect(crypto.downloadAttachment).not.toHaveBeenCalled();
});

test('sends under the current epoch and shows the stored message once', async () => {
  const { api, socket, conv } = setup([]);
  await conv.start();
  await conv.send('hello');
  expect(api.dmKey).toHaveBeenCalledWith('c1');
  expect(socket.send).toHaveBeenCalledWith(
    'c1',
    '2:hello',
    2,
    expect.stringMatching(/^[0-9a-f]{32}$/),
  );
  // The server's echo of the same message is not shown twice.
  socket.onMessage?.({
    id: 'sent-1',
    conversationId: 'c1',
    userId: ME,
    content: '2:hello',
    keyVersion: 2,
  });
  await flush();
  expect(conv.lines).toEqual([
    { id: 'sent-1', userId: ME, sender: 'You', text: 'hello' },
  ]);
  // Our own echo is not a read receipt; start() sent the only one.
  expect(api.markDmRead).toHaveBeenCalledTimes(1);
});

test('shows the attachments the server acknowledged on our own message', async () => {
  const { conv, openSocket } = setup([]);
  // A real DmSocket over a fake wire: the server sends the sender only this ack, no echo.
  const reply = (type: string, data: Record<string, unknown>) =>
    setImmediate(() => wire.onmessage?.({ data: JSON.stringify({ type, data }) }));
  const wire: SocketLike = {
    send: raw => {
      const { type, data } = JSON.parse(raw);
      if (type === 'subscribe_dm')
        reply('dm_subscribed', { conversation_id: data.conversation_id });
      if (type === 'dm_message')
        reply('dm_message_ack', {
          id: 'sent-1',
          nonce: data.nonce,
          conversation_id: data.conversation_id,
          attachments: [
            { id: 'f1', file_type: 'photo', mime_type: 'image/png', file_size: 9 },
            { id: 'malformed' },
          ],
        });
    },
    close: jest.fn(),
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  };
  openSocket.mockImplementationOnce(
    async () => Reflect.construct(DmSocket, [wire, 5000, {}]) as DmSocket,
  );
  await conv.start();
  await conv.send('', { attachmentIds: ['f1'] });
  expect(conv.lines).toEqual([
    {
      id: 'sent-1',
      userId: ME,
      sender: 'You',
      text: '',
      attachments: [
        { id: 'f1', fileType: 'photo', fileSize: 9, mimeType: 'image/png' },
      ],
    },
  ]);
  conv.close();
});

test('moves to a newer epoch a peer uses and retries the lookup after a failure', async () => {
  const { api, socket, conv } = setup([]);
  await conv.start();
  await conv.send('a');
  socket.onMessage?.({
    id: 'p',
    conversationId: 'c1',
    userId: PEER,
    content: '3:new',
    keyVersion: 3,
  });
  await flush();
  await conv.send('b');
  expect(socket.send).toHaveBeenLastCalledWith(
    'c1',
    '3:b',
    3,
    expect.any(String),
  );

  socket.send.mockRejectedValueOnce(new Error('stale epoch'));
  await expect(conv.send('c')).rejects.toThrow('stale epoch');
  api.dmKey.mockClear();
  await conv.send('d');
  expect(api.dmKey).toHaveBeenCalledWith('c1');
});

test('refuses to send before connecting and releases keys on close', async () => {
  const { socket, conv } = setup();
  await expect(conv.send('x')).rejects.toThrow('Not connected');
  await conv.start();
  conv.close();
  await flush();
  expect(socket.close).toHaveBeenCalled();
  expect(crypto.releaseKey).toHaveBeenCalledWith('Kw1');
  expect(crypto.releaseKey).toHaveBeenCalledWith('Kw2');
  // Nothing arrives after close.
  socket.onMessage?.({
    id: 'late',
    conversationId: 'c1',
    userId: PEER,
    content: '1:late',
    keyVersion: 1,
  });
  await flush();
  expect(conv.lines.map(l => l.id)).toEqual(['m1', 'm2']);
});

test('closes a socket that opens after the conversation closed', async () => {
  const { socket, conv, openSocket } = setup();
  let release!: () => void;
  openSocket.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        release = () => resolve(socket as unknown as DmSocket);
      }),
  );
  const starting = conv.start();
  await flush();
  conv.close();
  release();
  await starting;
  expect(socket.close).toHaveBeenCalled();
  expect(socket.subscribe).not.toHaveBeenCalled();
});

test('subscribes before reading history, so a message sent in between is kept', async () => {
  const { api, socket, conv } = setup([row('m1', '1:hi')]);
  const order: string[] = [];
  socket.subscribe.mockImplementationOnce(async () => {
    order.push('subscribe');
  });
  api.dmHistory.mockImplementationOnce(async () => {
    order.push('history');
    // Arrives after the subscription, before the history page is decrypted.
    socket.onMessage?.({
      id: 'm2',
      conversationId: 'c1',
      userId: PEER,
      content: '1:between',
      keyVersion: 1,
    });
    return [row('m1', '1:hi')];
  });
  await conv.start();
  await flush();
  expect(order).toEqual(['subscribe', 'history']);
  expect(conv.lines.map(l => l.text)).toEqual(['hi', 'between']);
});

test('allocates no key after close, even mid-fetch', async () => {
  const { api, conv } = setup();
  let resolveKey!: (k: { wrappedKey: string; keyVersion: number }) => void;
  api.dmKey.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        resolveKey = resolve;
      }),
  );
  const starting = conv.start();
  await flush();
  conv.close();
  resolveKey({ wrappedKey: 'w1', keyVersion: 1 });
  await starting;
  await flush();
  // Epoch 1's wrap arrived after close and was never unwrapped; epoch 2's, unwrapped
  // before close, was released by it.
  expect(crypto.unwrapChannelKey).not.toHaveBeenCalledWith('w1', 'ID');
  expect(crypto.releaseKey).toHaveBeenCalledWith('Kw2');

  // A key whose unwrap finishes after close is released at once.
  const late = setup();
  let finishUnwrap!: (h: string) => void;
  crypto.unwrapChannelKey.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finishUnwrap = resolve;
      }),
  );
  const lateStart = late.conv.start();
  await flush();
  late.conv.close();
  finishUnwrap('Kw1');
  await lateStart;
  await flush();
  expect(crypto.releaseKey).toHaveBeenCalledWith('Kw1');
});

test('keeps live arrival order across a slow key lookup and marks them read', async () => {
  const { api, socket, conv } = setup([]);
  await conv.start();
  api.markDmRead.mockClear();
  let releaseKey3!: () => void;
  api.dmKey.mockImplementationOnce(
    (_id: string, version?: number) =>
      new Promise(resolve => {
        releaseKey3 = () =>
          resolve({ wrappedKey: `w${version}`, keyVersion: version as number });
      }),
  );
  socket.onMessage?.({
    id: 'a',
    conversationId: 'c1',
    userId: PEER,
    content: '3:first',
    keyVersion: 3,
  });
  socket.onMessage?.({
    id: 'b',
    conversationId: 'c1',
    userId: PEER,
    content: '2:second',
    keyVersion: 2,
  });
  await flush();
  releaseKey3();
  await flush();
  await flush();
  expect(conv.lines.map(l => l.text)).toEqual(['first', 'second']);
  // Both arrived together, so one receipt covers them.
  expect(api.markDmRead).toHaveBeenCalledTimes(1);
});

test('keeps an acknowledged send below an earlier message still decrypting', async () => {
  const { api, socket, conv } = setup([]);
  await conv.start();
  let releaseKey1!: () => void;
  api.dmKey.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        releaseKey1 = () => resolve({ wrappedKey: 'w1', keyVersion: 1 });
      }),
  );
  socket.onMessage?.({
    id: 'early',
    conversationId: 'c1',
    userId: PEER,
    content: '1:earlier',
    keyVersion: 1,
  });
  await flush();
  const sending = conv.send('later');
  await flush();
  releaseKey1();
  await sending;
  expect(conv.lines.map(l => l.text)).toEqual(['earlier', 'later']);
});

const live = (id: string, content: string, keyVersion: number): DmMessage => ({
  id,
  conversationId: 'c1',
  userId: PEER,
  content,
  keyVersion,
});

test('backs off a refused epoch, then fetches it again', async () => {
  const { api, socket, conv } = setup([]);
  await conv.start();
  const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
  api.dmKey.mockRejectedValueOnce(new Error('404'));
  socket.onMessage?.(live('a', '2:one', 2));
  socket.onMessage?.(live('b', '2:two', 2));
  await flush();
  expect(conv.lines.map(l => [l.text, !!l.unreadable])).toEqual([
    [expect.stringMatching(/could not be loaded/), true],
    [expect.stringMatching(/could not be loaded/), true],
  ]);
  // Refused once: the second message did not ask again.
  expect(api.dmKey).toHaveBeenCalledTimes(1);
  now.mockReturnValue(40_000);
  socket.onMessage?.(live('c', '2:three', 2));
  await flush();
  expect(conv.lines.at(-1)?.text).toBe('three');
  expect(api.dmKey).toHaveBeenCalledTimes(2);
  expect(api.dmKey).toHaveBeenLastCalledWith('c1', 2);
  now.mockRestore();
});

test('refuses a key the server serves for another epoch', async () => {
  const { api, socket, conv } = setup([]);
  await conv.start();
  api.dmKey.mockResolvedValueOnce({ wrappedKey: 'w9', keyVersion: 9 });
  socket.onMessage?.(live('a', '3:x', 3));
  await flush();
  expect(conv.lines[0].unreadable).toBe(true);
  expect(crypto.unwrapChannelKey).not.toHaveBeenCalled();
});

test('moves epochs only on a message that decrypts, and skips far-off labels', async () => {
  const { api, socket, conv } = setup([row('m1', '2:hi', 2)]);
  await conv.start();
  await conv.send('a');
  api.dmKey.mockClear();
  api.markDmRead.mockClear();
  // Within one of the epoch seen: fetched, but it does not decrypt.
  socket.onMessage?.(live('x', '2:forged', 3));
  // Far past it: not even fetched.
  socket.onMessage?.(live('y', '9:far', 9));
  await flush();
  expect(conv.lines.slice(-2).map(l => l.unreadable)).toEqual([true, true]);
  expect(api.dmKey).toHaveBeenCalledTimes(1);
  expect(api.dmKey).toHaveBeenCalledWith('c1', 3);
  // No read receipt for what could not be shown, and sends stay on epoch 2.
  expect(api.markDmRead).not.toHaveBeenCalled();
  await conv.send('b');
  expect(socket.send).toHaveBeenLastCalledWith(
    'c1',
    '2:b',
    2,
    expect.any(String),
  );
});

test('opens an unlabelled row with the current key', async () => {
  const { api, conv } = setup([row('m1', '2:old', 0)]);
  await conv.start();
  expect(conv.lines[0].text).toBe('old');
  expect(api.dmKey).toHaveBeenCalledWith('c1');
});

test('puts live messages older than the history page before it', async () => {
  const { api, socket, conv } = setup([]);
  api.dmHistory.mockImplementationOnce(async () => {
    for (const id of ['a', 'b', 'c', 'd'])
      socket.onMessage?.(live(id, `1:${id}`, 1));
    await flush();
    // The page already ends at c; a fell off its start and d came after it.
    return [row('b', '1:b'), row('c', '1:c')];
  });
  await conv.start();
  await flush();
  expect(conv.lines.map(l => l.id)).toEqual(['a', 'b', 'c', 'd']);
});

test('shows a dropped socket until reopened', async () => {
  const { socket, conv, changes } = setup([]);
  await conv.start();
  changes.mockClear();
  socket.onDropped?.();
  expect(conv.dropped).toBe(true);
  expect(changes).toHaveBeenCalled();
});

test('follows the newest proven epoch for unlabelled and legacy rows', async () => {
  const { api, socket, conv } = setup([row('m1', '2:old', 0)]);
  await conv.start();
  // The current key is proven as epoch 2; a peer then proves epoch 3.
  socket.onMessage?.(live('a', '3:new', 3));
  // A legacy row labelled 1 but written under epoch 3 opens with the newest key.
  socket.onMessage?.(live('b', '3:legacy', 1));
  await flush();
  expect(conv.lines.map(l => l.text)).toEqual(['old', 'new', 'legacy']);
  // Current (no version), then 2, 3 and 1 by version; the fallback reuses 3.
  expect(api.dmKey).toHaveBeenCalledTimes(4);
});

test('sends no startup read receipt when the newest line is unreadable', async () => {
  const { api, conv } = setup([row('m1', '1:hi'), row('m2', '9:bad', 2)]);
  await conv.start();
  expect(conv.lines.at(-1)?.unreadable).toBe(true);
  expect(api.markDmRead).not.toHaveBeenCalled();
});

test('asks the server for the current epoch when only an old key is proven', async () => {
  // Labelled 1 but written under the current epoch 2; the epoch-1 key unwraps fine.
  const { api, conv } = setup([row('m1', '2:legacy', 1)]);
  await conv.start();
  expect(conv.lines[0].text).toBe('legacy');
  expect(api.dmKey).toHaveBeenCalledWith('c1');
});

test('looks the current epoch up again when a legacy fallback stops working', async () => {
  const { api, socket, conv } = setup([row('m1', '2:old', 1)]);
  const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
  await conv.start();
  expect(conv.lines[0].text).toBe('old');
  // The server rotates to 3; a legacy peer still labels its writes 1.
  api.dmKey.mockImplementation(async (_id: string, version?: number) => ({
    wrappedKey: `w${version ?? 3}`,
    keyVersion: version ?? 3,
  }));
  socket.onMessage?.(live('a', '3:soon', 1));
  await flush();
  // Within the back-off: no new lookup, so it stays unreadable.
  expect(conv.lines[1].unreadable).toBe(true);
  now.mockReturnValue(40_000);
  socket.onMessage?.(live('b', '3:later', 1));
  await flush();
  expect(conv.lines[2].text).toBe('later');
  now.mockRestore();
});

test('waits for live messages still decrypting before the startup read receipt', async () => {
  const { api, socket, conv } = setup([row('m1', '1:hi')]);
  let release!: () => void;
  api.dmHistory.mockImplementationOnce(async () => {
    // A newer live message whose key arrives late and then fails.
    api.dmKey.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          release = () => reject(new Error('404'));
        }),
    );
    socket.onMessage?.(live('m2', '5:late', 5));
    return [row('m1', '1:hi')];
  });
  const starting = conv.start();
  await flush();
  release();
  await starting;
  expect(conv.lines.at(-1)?.unreadable).toBe(true);
  expect(api.markDmRead).not.toHaveBeenCalled();
});

test('sends a live read receipt only once queued messages settle', async () => {
  const { api, socket, conv } = setup([]);
  await conv.start();
  api.markDmRead.mockClear();
  let release!: () => void;
  api.dmKey.mockImplementationOnce(async () => ({
    wrappedKey: 'w1',
    keyVersion: 1,
  }));
  api.dmKey.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        release = () => reject(new Error('404'));
      }),
  );
  socket.onMessage?.(live('a', '1:first', 1));
  socket.onMessage?.(live('b', '2:second', 2));
  await flush();
  // The first is shown, but the second is still pending: no receipt yet.
  expect(conv.lines.map(l => l.id)).toEqual(['a']);
  expect(api.markDmRead).not.toHaveBeenCalled();
  release();
  await flush();
  expect(conv.lines[1].unreadable).toBe(true);
  expect(api.markDmRead).not.toHaveBeenCalled();
  socket.onMessage?.(live('c', '1:third', 1));
  await flush();
  expect(api.markDmRead).toHaveBeenCalledTimes(1);
});

test('flushes a pending read receipt after a queued send', async () => {
  const { api, socket, conv } = setup([]);
  await conv.start();
  api.markDmRead.mockClear();
  let release!: () => void;
  api.dmKey.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        release = () => resolve({ wrappedKey: 'w1', keyVersion: 1 });
      }),
  );
  socket.onMessage?.(live('in', '1:incoming', 1));
  await flush();
  const sending = conv.send('reply');
  await flush();
  release();
  await sending;
  expect(conv.lines.map(l => l.id)).toEqual(['in', 'sent-1']);
  expect(api.markDmRead).toHaveBeenCalledTimes(1);
});

test('shares a 1013 manual-reopen floor across DMs without scheduling an open', async () => {
  const { api, gate, conv, openSocket, socket } = setup([]);
  await conv.start();
  const firstOptions = openSocket.mock.calls[0][1] as {
    isCurrent: () => boolean;
    onOverload: (ms: number) => void;
    signal: AbortSignal;
  };
  expect(firstOptions.isCurrent()).toBe(true);
  firstOptions.onOverload(3000);
  expect(gate.recordOverload).toHaveBeenCalledWith(3000);
  conv.close();
  expect(firstOptions.isCurrent()).toBe(false);
  expect(firstOptions.signal.aborted).toBe(true);
  // Closing one screen must not retire the shared API owner.
  expect(gate.active).toBe(true);

  const otherDm = new Conversation(
    api as unknown as ConcordApi,
    'ID' as KeyHandle,
    'c2',
    ME,
    openSocket,
  );
  await expect(otherDm.start()).rejects.toThrow('reconnect cooldown');
  expect(api.wsTicket).toHaveBeenCalledTimes(1);
  expect(openSocket).toHaveBeenCalledTimes(1);
  expect(socket.subscribe).not.toHaveBeenCalledWith('c2');

  gate.advance(2999);
  // Time passing must not auto-reopen.
  expect(api.wsTicket).toHaveBeenCalledTimes(1);
  const stillEarly = new Conversation(
    api as unknown as ConcordApi,
    'ID' as KeyHandle,
    'c2',
    ME,
    openSocket,
  );
  await expect(stillEarly.start()).rejects.toThrow('reconnect cooldown');
  expect(api.wsTicket).toHaveBeenCalledTimes(1);
  gate.advance(1);
  // Equality permits only a later manual action.
  expect(api.wsTicket).toHaveBeenCalledTimes(1);
  const manualReopen = new Conversation(
    api as unknown as ConcordApi,
    'ID' as KeyHandle,
    'c2',
    ME,
    openSocket,
  );
  await manualReopen.start();
  expect(api.wsTicket).toHaveBeenCalledTimes(2);
  expect(openSocket).toHaveBeenCalledTimes(2);
  expect(socket.subscribe).toHaveBeenCalledWith('c2');
  manualReopen.close();

  const fresh = setup([]);
  await fresh.conv.start();
  expect(fresh.api.wsTicket).toHaveBeenCalledTimes(1);
  expect(fresh.gate.active).toBe(true);
  fresh.conv.close();
});

test('an actual native 1013 close in DmSocket blocks a different DM on the same API', async () => {
  const { api, gate } = setup([]);
  const native = {
    send: jest.fn(),
    close: jest.fn(),
    onopen: null as (() => void) | null,
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onerror: null as (() => void) | null,
    onclose: null as
      ((event: { code?: unknown; reason?: unknown }) => void) | null,
  };
  const openSocket = jest.fn(
    (url: string, options?: unknown) =>
      Reflect.apply(DmSocket.open, DmSocket, [
        url,
        () => native as unknown as SocketLike,
        15000,
        options,
      ]) as Promise<DmSocket>,
  );
  const first = new Conversation(
    api as unknown as ConcordApi,
    'ID' as KeyHandle,
    'c1',
    ME,
    openSocket,
  );
  const starting = first.start();
  await flush();
  expect(native.onopen).not.toBeNull();
  (native.onopen as unknown as () => void)();
  await flush();
  expect(native.onmessage).not.toBeNull();
  (native.onmessage as unknown as (event: { data: unknown }) => void)({
    data: JSON.stringify({
      type: 'dm_subscribed',
      data: { conversation_id: 'c1' },
    }),
  });
  await starting;
  expect(native.send).toHaveBeenCalledWith(
    JSON.stringify({ type: 'subscribe_dm', data: { conversation_id: 'c1' } }),
  );
  expect(native.onclose).not.toBeNull();
  (
    native.onclose as unknown as (event: {
      code?: unknown;
      reason?: unknown;
    }) => void
  )({
    code: 1013,
    reason: 'retry_after_ms=3000',
  });
  expect(first.dropped).toBe(true);
  expect(gate.recordOverload).toHaveBeenCalledWith(3000);
  first.close();

  // A wrong extra factory invocation fails immediately in the pre-fix source.
  openSocket.mockImplementation(() =>
    Promise.reject(new Error('unexpected socket open')),
  );
  const second = new Conversation(
    api as unknown as ConcordApi,
    'ID' as KeyHandle,
    'c2',
    ME,
    openSocket,
  );
  await expect(second.start()).rejects.toThrow('reconnect cooldown');
  expect(api.wsTicket).toHaveBeenCalledTimes(1);
  expect(openSocket).toHaveBeenCalledTimes(1);
});

test('native 1013 uses the real API-owned gate across DMs until an exact manual reopen', async () => {
  class NativeDmSocket implements SocketLike {
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: ((event?: { code?: unknown; reason?: unknown }) => void) | null =
      null;
    sent: string[] = [];
    send(data: string): void {
      this.sent.push(data);
    }
    close(): void {}
    open(): void {
      this.onopen?.();
    }
    frame(type: string, data: Record<string, unknown>): void {
      this.onmessage?.({ data: JSON.stringify({ type, data }) });
    }
    end(code: number, reason: string): void {
      this.onclose?.({ code, reason });
    }
  }

  jest.useFakeTimers();
  try {
    const fetchImpl = jest.fn(async (url: string, _init: RequestInit) => {
      let body: Record<string, unknown>;
      if (url.endsWith('/server/capabilities')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ features: { collectionPagesV1: false } }),
        } as Response;
      }
      if (url.endsWith('/auth/ws-ticket')) body = { ticket: 'ticket' };
      else if (url.endsWith('/messages')) body = { messages: [] };
      else if (url.endsWith('/read')) body = {};
      else throw new Error('unexpected HTTP route');
      return { ok: true, status: 200, json: async () => body } as Response;
    });
    const ticketCalls = () =>
      fetchImpl.mock.calls.filter(([url]) => url.endsWith('/auth/ws-ticket'))
        .length;
    const api = new ConcordApi(
      'https://x.test',
      'machine-id',
      fetchImpl as unknown as typeof fetch,
    );
    const owner = api.wsReconnect;
    const nativeSockets: NativeDmSocket[] = [];
    const createNative = jest.fn(() => {
      const native = new NativeDmSocket();
      nativeSockets.push(native);
      return native;
    });
    const openSocket = jest.fn((url: string, options: DmSocketOpenOptions) =>
      DmSocket.open(url, createNative, 15000, options),
    );
    const microtasks = async () => {
      for (let i = 0; i < 14; i++) await Promise.resolve();
    };
    const first = new Conversation(
      api,
      'ID' as KeyHandle,
      'first-dm',
      ME,
      openSocket,
    );
    const firstStart = first.start();
    await microtasks();
    expect(nativeSockets).toHaveLength(1);
    nativeSockets[0].open();
    await microtasks();
    nativeSockets[0].frame('dm_subscribed', { conversation_id: 'first-dm' });
    await firstStart;
    expect(api.wsReconnect).toBe(owner);
    expect(ticketCalls()).toBe(1);
    expect(nativeSockets[0].sent).toEqual([
      JSON.stringify({
        type: 'subscribe_dm',
        data: { conversation_id: 'first-dm' },
      }),
    ]);

    nativeSockets[0].end(1013, 'retry_after_ms=3000');
    expect(first.dropped).toBe(true);
    first.close();
    const freshApi = new ConcordApi(
      'https://other.test',
      'new-machine-id',
      fetchImpl as unknown as typeof fetch,
    );
    expect(freshApi.wsReconnect).not.toBe(owner);
    expect(() => freshApi.wsReconnect.assertCanOpen()).not.toThrow();
    const otherDm = new Conversation(
      api,
      'ID' as KeyHandle,
      'second-dm',
      ME,
      openSocket,
    );
    await expect(otherDm.start()).rejects.toBeInstanceOf(
      WsReconnectCooldownError,
    );
    expect(ticketCalls()).toBe(1);
    expect(createNative).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(2999);
    await microtasks();
    expect(ticketCalls()).toBe(1);
    expect(createNative).toHaveBeenCalledTimes(1);
    const stillEarly = new Conversation(
      api,
      'ID' as KeyHandle,
      'second-dm',
      ME,
      openSocket,
    );
    await expect(stillEarly.start()).rejects.toMatchObject({ retryAfterMs: 1 });
    expect(ticketCalls()).toBe(1);
    jest.advanceTimersByTime(1);
    await microtasks();
    expect(ticketCalls()).toBe(1);
    expect(createNative).toHaveBeenCalledTimes(1);

    const reopened = new Conversation(
      api,
      'ID' as KeyHandle,
      'second-dm',
      ME,
      openSocket,
    );
    const manualStart = reopened.start();
    await microtasks();
    expect(nativeSockets).toHaveLength(2);
    nativeSockets[1].open();
    await microtasks();
    nativeSockets[1].frame('dm_subscribed', { conversation_id: 'second-dm' });
    await manualStart;
    expect(ticketCalls()).toBe(2);
    expect(openSocket).toHaveBeenCalledTimes(2);
    expect(nativeSockets[1].sent).toEqual([
      JSON.stringify({
        type: 'subscribe_dm',
        data: { conversation_id: 'second-dm' },
      }),
    ]);
    expect(api.wsReconnect).toBe(owner);
    reopened.close();
  } finally {
    jest.useRealTimers();
  }
});

test.each(['closed', 'retired', 'cooldown'] as const)(
  'discards a pending ticket before socket construction when owner is %s',
  async reason => {
    const { api, gate, conv, openSocket, socket } = setup([]);
    let finishTicket!: (ticket: string) => void;
    api.wsTicket.mockImplementationOnce(
      () =>
        new Promise<string>(resolve => {
          finishTicket = resolve;
        }),
    );
    const starting = conv.start();
    await flush();
    expect(api.wsTicket).toHaveBeenCalledTimes(1);
    if (reason === 'closed') conv.close();
    else if (reason === 'retired') gate.retire();
    else gate.recordOverload(5000);
    finishTicket('late-ticket');
    await Promise.allSettled([starting]);
    expect(openSocket).not.toHaveBeenCalled();
    expect(socket.subscribe).not.toHaveBeenCalled();
    expect(api.dmHistory).not.toHaveBeenCalled();
    expect(api.dmKey).not.toHaveBeenCalled();
    expect(crypto.unwrapChannelKey).not.toHaveBeenCalled();
    if (reason === 'closed') expect(gate.active).toBe(true);
  },
);

test('aborts a pending socket open and closes a late returned socket before subscribe', async () => {
  const { api, gate, socket } = setup([]);
  let finishOpen!: (socket: DmSocket) => void;
  const openSocket = jest.fn(
    (_url: string, _options?: unknown) =>
      new Promise<DmSocket>(resolve => {
        finishOpen = resolve;
      }),
  );
  const conv = new Conversation(
    api as unknown as ConcordApi,
    'ID' as KeyHandle,
    'c1',
    ME,
    openSocket,
  );
  const starting = conv.start();
  await flush();
  expect(openSocket).toHaveBeenCalledTimes(1);
  const options = openSocket.mock.calls[0][1] as {
    isCurrent: () => boolean;
    onOverload: (ms: number) => void;
    signal: AbortSignal;
  };
  conv.close();
  expect(options.signal.aborted).toBe(true);
  expect(options.isCurrent()).toBe(false);
  options.onOverload(3000);
  expect(gate.recordOverload).not.toHaveBeenCalled();
  finishOpen(socket as unknown as DmSocket);
  await Promise.allSettled([starting]);
  expect(socket.close).toHaveBeenCalledTimes(1);
  expect(socket.subscribe).not.toHaveBeenCalled();
  expect(api.dmHistory).not.toHaveBeenCalled();
});

test('a retired owner ignores a saved overload callback and cannot start another DM', async () => {
  const { api, gate, conv, openSocket } = setup([]);
  await conv.start();
  const options = openSocket.mock.calls[0][1] as {
    isCurrent: () => boolean;
    onOverload: (ms: number) => void;
  };
  gate.retire();
  expect(options.isCurrent()).toBe(false);
  options.onOverload(3000);
  expect(gate.recordOverload).not.toHaveBeenCalled();
  const next = new Conversation(
    api as unknown as ConcordApi,
    'ID' as KeyHandle,
    'c2',
    ME,
    openSocket,
  );
  await expect(next.start()).rejects.toThrow('retired owner');
  expect(api.wsTicket).toHaveBeenCalledTimes(1);
  expect(openSocket).toHaveBeenCalledTimes(1);
});
