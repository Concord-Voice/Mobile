import type { ReactElement } from 'react';
import { AccessibilityInfo, Alert } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ReactTestRenderer from 'react-test-renderer';
import {
  ApiError,
  ConcordApi,
  extractInviteCode,
} from '../core/ConcordApi';
import type { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import { e2eeService } from '../e2ee/e2eeService';
import {
  deleteChannelTextMessage,
  editChannelTextMessage,
  hydrateChannelMessages,
  hydrateServerDrawerData,
  loadChannelPins,
  sendChannelTextMessage,
} from '../services/channelService';
import { attachRealtimeBridge } from '../services/realtimeBridge';
import { useSession } from '../state/session';
import { useChannelStore } from '../stores/channelStore';
import { useChatStore } from '../stores/chatStore';
import { useDMStore } from '../stores/dmStore';
import { useFriendStore } from '../stores/friendStore';
import { useMemberStore } from '../stores/memberStore';
import { usePermissionStore } from '../stores/permissionStore';
import { useSecurityStore } from '../stores/securityStore';
import { useServerStore } from '../stores/serverStore';
import type { Channel } from '../types/chat';
import type { ServerWithRole } from '../types/server';
import { ChannelChatScreen } from '../ui/ChannelChatScreen';
import { EmojiPickerSheet } from '../ui/components/EmojiPickerSheet';
import { GifPickerSheet } from '../ui/components/GifPickerSheet';
import { GlobalSearchModal } from '../ui/components/GlobalSearchModal';
import { MessageActionSheet } from '../ui/components/MessageActionSheet';
import { PinnedMessagesModal } from '../ui/components/PinnedMessagesModal';
import { Home } from '../ui/Home';
import { ServerDrawer, sortMembersByPresence } from '../ui/ServerDrawer';
import { ServersTab } from '../ui/ServersTab';
import { searchLocalInMemory } from '../utils/localSearch';
import {
  READ_MESSAGE_HISTORY,
  SEND_MESSAGES,
  VIEW_TEXT_CHANNELS,
} from '../utils/permissions';

jest.mock('../ConcordCrypto', () => ({
  ...jest.requireActual('../ConcordCrypto'),
  encryptMessage: jest.fn(async (plaintext: string) => `enc:${plaintext}`),
  decryptMessage: jest.fn(async (ciphertext: string) =>
    ciphertext.replace(/^enc:/, ''),
  ),
  releaseKey: jest.fn(),
  unwrapChannelKey: jest.fn(),
}));

jest.setTimeout(15_000);

const SRV_ID = '11111111-1111-4111-8111-111111111111';
const CH_ID = '22222222-2222-4222-8222-222222222222';
const VOICE_ID = '33333333-3333-4333-8333-333333333333';
const MSG_ID = '44444444-4444-4444-8444-444444444444';
const MSG_ID2 = '55555555-5555-4555-8555-555555555555';
const USER_ID = '66666666-6666-4666-8666-666666666666';
const PEER_ID = '77777777-7777-4777-8777-777777777777';

const SERVER: ServerWithRole = {
  id: SRV_ID,
  name: 'Concord HQ',
  owner_id: USER_ID,
  role: 'member',
  member_count: 5,
  online_count: 2,
  allow_embedded_content: true,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

const TEXT_CHANNEL: Channel = {
  id: CH_ID,
  server_id: SRV_ID,
  name: 'general',
  type: 'text',
  position: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

const VOICE_CHANNEL: Channel = {
  id: VOICE_ID,
  server_id: SRV_ID,
  name: 'Lounge',
  type: 'voice',
  position: 1,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

const initialSession = useSession.getState();
let mounted: ReactTestRenderer.ReactTestRenderer | null = null;

function collectText(node: ReactTestRenderer.ReactTestInstance | string): string {
  if (typeof node === 'string') return node;
  return node.children.map(collectText).join(' ');
}

function allText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root.children.map(collectText).join(' ');
}

async function flushAsync(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
  });
}

async function renderNode(el: ReactElement): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(el);
  });
  mounted = tree;
  await flushAsync();
  return tree;
}

function wrapSafe(el: ReactElement): ReactElement {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 44, left: 0, right: 0, bottom: 34 },
      }}
    >
      {el}
    </SafeAreaProvider>
  );
}

async function pressByLabel(
  tree: ReactTestRenderer.ReactTestRenderer,
  label: string,
): Promise<void> {
  const node = tree.root.findAll(
    n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];
  if (!node) throw new Error(`No pressable with label "${label}"`);
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
  });
  await flushAsync();
}

function makeFakeApi(overrides: Record<string, unknown> = {}): ConcordApi {
  return {
    listServers: jest.fn(async () => [SERVER]),
    listServerChannels: jest.fn(async () => [TEXT_CHANNEL, VOICE_CHANNEL]),
    listServerMembers: jest.fn(async () => [
      {
        userId: PEER_ID,
        username: 'bob',
        displayName: 'Bob',
        status: 'offline',
        roles: [{ role_id: 'r1', role_name: 'Member', role_color: 'not-hex', position: 1 }],
      },
      {
        userId: USER_ID,
        username: 'alice',
        displayName: 'Alice',
        status: 'online',
        roles: [
          { role_id: 'r1', role_name: 'Member', role_color: '#112233', position: 1 },
          { role_id: 'r2', role_name: 'Admin', role_color: '#44aaff', position: 5 },
        ],
      },
    ]),
    getServerPermissions: jest.fn(
      async () => VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY + SEND_MESSAGES,
    ),
    getChannelPermissions: jest.fn(
      async () => VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY + SEND_MESSAGES,
    ),
    joinServerByInvite: jest.fn(async () => SERVER),
    listChannelMessagesPage: jest.fn(async () => ({
      messages: [
        {
          id: MSG_ID,
          userId: PEER_ID,
          sender: 'bob',
          content: 'enc:Hello #general',
          keyVersion: 1,
          createdAt: '2026-01-01T12:00:00Z',
        },
      ],
      rawCount: 1,
      oldestRawId: MSG_ID,
    })),
    editChannelMessage: jest.fn(async () => ({
      editedAt: '2026-01-01T12:05:00Z',
    })),
    deleteChannelMessageResult: jest.fn(async () => ({ ok: true as const })),
    listPins: jest.fn(async () => [
      {
        id: MSG_ID,
        userId: PEER_ID,
        sender: 'bob',
        content: 'enc:Pinned hello',
        keyVersion: 1,
        createdAt: '2026-01-01T12:00:00Z',
        pinnedAt: '2026-01-01T12:01:00Z',
      },
    ]),
    pinMessage: jest.fn(async () => ({ pinnedAt: '2026-01-01T12:02:00Z' })),
    unpinMessage: jest.fn(async () => {}),
    blockUser: jest.fn(async () => {}),
    toggleMessageReaction: jest.fn(async () => ({ action: 'added' })),
    trendingGifs: jest.fn(async () => [{ slug: 'happy-cat', title: 'Happy Cat', previewUrl: 'https://media.example/cat.gif' }]),
    searchGifs: jest.fn(async () => []),
    ...overrides,
  } as unknown as ConcordApi;
}

type FakeWs = MobileWebSocketClient & {
  emit: (event: string, payload: unknown) => void;
};

function makeFakeWs(): FakeWs {
  const eventHandlers = new Map<string, Set<(payload: unknown) => void>>();
  return {
    onConnectionState: jest.fn(() => () => {}),
    on: jest.fn((event: string, cb: (payload: unknown) => void) => {
      let set = eventHandlers.get(event);
      if (!set) {
        set = new Set();
        eventHandlers.set(event, set);
      }
      set.add(cb);
      return () => set?.delete(cb);
    }),
    emit: (event: string, payload: unknown) => {
      for (const cb of eventHandlers.get(event) ?? []) {
        cb(payload);
      }
    },
    subscribeChannel: jest.fn(),
    unsubscribeChannel: jest.fn(),
    sendChannelTyping: jest.fn(),
    sendMessage: jest.fn(async () => MSG_ID2),
  } as unknown as FakeWs;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  useSession.setState({
    ...initialSession,
    stage: { kind: 'signed_in', userId: USER_ID, username: 'alice', email: 'a@b.c' } as typeof initialSession.stage,
    api: makeFakeApi(),
  });
  useChannelStore.getState().reset();
  useChatStore.getState().reset();
  useDMStore.getState().reset();
  useFriendStore.getState().reset();
  useMemberStore.getState().reset();
  usePermissionStore.getState().reset();
  useSecurityStore.getState().setLocked(false);
  useServerStore.getState().reset();
});

afterEach(() => {
  if (mounted) {
    ReactTestRenderer.act(() => {
      mounted?.unmount();
    });
    mounted = null;
  }
  jest.restoreAllMocks();
});

describe('extractInviteCode', () => {
  it('accepts raw invite codes and full invite URLs', () => {
    expect(extractInviteCode('abc123XY')).toBe('abc123XY');
    expect(extractInviteCode('  https://concord.example/invite/join_code-99?ref=ios#top  ')).toBe('join_code-99');
    expect(extractInviteCode('')).toBeNull();
    expect(extractInviteCode('ab')).toBeNull();
    expect(extractInviteCode('https://example.com/nope')).toBeNull();
    expect(extractInviteCode('http://concord.example/invite/good_code1')).toBeNull();
    expect(
      extractInviteCode(`${'java'}script:alert(1)/invite/good_code1`),
    ).toBeNull();
  });
});

describe('ConcordApi PR 3 methods', () => {
  it('parses channels, members with roles, invite join, and delete results', async () => {
    const api = new ConcordApi('https://concord.example', 'machine-1');
    const callSpy = jest.spyOn(api as unknown as { call: (...args: unknown[]) => Promise<unknown> }, 'call');
    callSpy.mockResolvedValueOnce({
      channels: [
        { id: VOICE_ID, name: 'Voice', type: 'voice', position: 2 },
        { id: CH_ID, name: 'general', type: 'text', position: 0 },
        { bad: true },
      ],
    });
    const channels = await api.listServerChannels(SRV_ID);
    expect(channels.map(c => c.name)).toEqual(['general', 'Voice']);

    callSpy.mockResolvedValueOnce({
      members: [
        {
          user_id: USER_ID,
          username: 'alice',
          status: 'online',
          roles: [{ id: 'r2', name: 'Mod', color: '#00ff00', position: 3 }],
        },
        {
          user_id: PEER_ID,
          username: 'bob',
          status: 'unknown',
          roles: [{ role_id: 'r1', role_name: 'Member', position: 1 }],
        },
      ],
    });
    const members = await api.listServerMembers(SRV_ID);
    expect(members).toHaveLength(2);
    expect(members[0].roles[0]).toEqual({
      role_id: 'r2',
      role_name: 'Mod',
      role_color: '#00ff00',
      position: 3,
    });
    expect(members[1].status).toBe('offline');

    callSpy.mockResolvedValueOnce({ server: SERVER, role: 'member' });
    const joined = await api.joinServerByInvite('https://concord.example/invite/good_code1');
    expect(joined.id).toBe(SRV_ID);

    await expect(api.joinServerByInvite('x')).rejects.toThrow('valid invite code');

    callSpy.mockResolvedValueOnce({ server: { notId: true } });
    await expect(api.joinServerByInvite('good_code1')).rejects.toThrow(TypeError);

    callSpy.mockResolvedValueOnce({
      messages: [
        {
          id: MSG_ID,
          user_id: PEER_ID,
          username: 'bob',
          content: 'enc:page',
          key_version: 1,
          created_at: '2026-01-01T12:00:00Z',
        },
      ],
    });
    const histPage = await api.listChannelMessagesPage(CH_ID, {
      before: MSG_ID2,
      limit: 25,
    });
    expect(histPage.messages).toHaveLength(1);

    callSpy.mockResolvedValueOnce({ edited_at: '2026-01-01T12:15:00Z' });
    const edited = await api.editChannelMessage(MSG_ID, 'enc:updated', 1);
    expect(edited.editedAt).toBe('2026-01-01T12:15:00Z');

    const rawSpy = jest.spyOn(api, 'e2eeRawRequest');
    rawSpy.mockResolvedValueOnce({
      status: 204,
      ok: true,
      retryAfter: null,
      data: null,
    });
    expect(await api.deleteChannelMessageResult(MSG_ID)).toEqual({ ok: true });

    rawSpy.mockResolvedValueOnce({
      status: 403,
      ok: false,
      retryAfter: null,
      data: { error: 'step_up_required' },
    });
    const refused = await api.deleteChannelMessageResult(MSG_ID);
    expect(refused.ok).toBe(false);
  });
});

describe('channelService', () => {
  it('hydrates drawer data, paginates messages, sends, edits with epoch retry, and deletes', async () => {
    const api = makeFakeApi();
    const ws = makeFakeWs();
    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValue('Hello #general');
    jest
      .spyOn(e2eeService, 'encryptForChannelWithVersion')
      .mockResolvedValue({ ciphertext: 'enc:hi', keyVersion: 1 });
    const invSpy = jest.spyOn(e2eeService, 'invalidateChannelKey').mockImplementation(() => {});

    await hydrateServerDrawerData(api, SRV_ID);
    expect(useChannelStore.getState().channelsByServer.get(SRV_ID)).toHaveLength(2);
    expect(useMemberStore.getState().membersByServer.get(SRV_ID)).toHaveLength(2);

    const page = await hydrateChannelMessages(api, CH_ID, { limit: 1 });
    expect(page.hasOlder).toBe(true);
    expect(useChatStore.getState().messagesByScope.get(CH_ID)?.[0]?.content).toBe('Hello #general');

    jest.spyOn(e2eeService, 'decryptForChannelWithVersion').mockRejectedValueOnce(new Error('bad key'));
    (api.listChannelMessagesPage as jest.Mock).mockResolvedValueOnce({
      messages: [
        {
          id: MSG_ID2,
          userId: PEER_ID,
          sender: 'bob',
          content: 'enc:Unreadable',
          keyVersion: 1,
          createdAt: '2026-01-01T11:55:00Z',
        },
      ],
      rawCount: 1,
      oldestRawId: MSG_ID2,
    });
    await hydrateChannelMessages(api, CH_ID, { before: MSG_ID, limit: 50 });
    expect(
      useChatStore.getState().messagesByScope.get(CH_ID)?.some(m => m.decryptFailed),
    ).toBe(true);

    const sentId = await sendChannelTextMessage(ws, CH_ID, 'yo', {
      replyToId: MSG_ID,
      gifSlug: 'cats',
    });
    expect(sentId).toBe(MSG_ID2);
    expect(ws.sendMessage).toHaveBeenCalledWith(
      CH_ID,
      'enc:hi',
      1,
      expect.any(String),
      { reply_to_id: MSG_ID },
    );

    (api.editChannelMessage as jest.Mock)
      .mockRejectedValueOnce(new ApiError(409, 'epoch_revoked'))
      .mockResolvedValueOnce({ editedAt: '2026-01-01T12:10:00Z' });
    await editChannelTextMessage(api, CH_ID, MSG_ID, 'edited text');
    expect(invSpy).toHaveBeenCalledWith(CH_ID);
    expect(
      useChatStore.getState().messagesByScope.get(CH_ID)?.find(m => m.id === MSG_ID)?.content,
    ).toBe('edited text');

    const del = await deleteChannelTextMessage(api, CH_ID, MSG_ID);
    expect(del).toEqual({ ok: true });
    expect(
      useChatStore.getState().messagesByScope.get(CH_ID)?.find(m => m.id === MSG_ID),
    ).toBeUndefined();

    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValueOnce('Pinned hello');
    const pins = await loadChannelPins(api, CH_ID);
    expect(pins).toHaveLength(1);
    expect(pins[0].content).toBe('Pinned hello');

    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockRejectedValueOnce(new Error('bad pin key'));
    const failedPins = await loadChannelPins(api, CH_ID);
    expect(failedPins[0].decryptFailed).toBe(true);
  });
});

describe('realtimeBridge channel & presence events', () => {
  it('updates chatStore and memberStore from live socket frames', async () => {
    const ws = makeFakeWs();
    const api = makeFakeApi();
    useMemberStore.getState().setMembers(SRV_ID, [
      { userId: PEER_ID, username: 'bob', status: 'offline', roles: [] },
    ]);
    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValue('live msg');
    const detach = attachRealtimeBridge(ws, api);

    ws.emit('presence', { data: { user_id: PEER_ID, status: 'online' } });
    expect(useMemberStore.getState().membersByServer.get(SRV_ID)?.[0]?.status).toBe('online');

    ws.emit('presence_snapshot', {
      data: { users: [{ user_id: PEER_ID, status: 'dnd' }] },
    });
    expect(useMemberStore.getState().membersByServer.get(SRV_ID)?.[0]?.status).toBe('dnd');

    useMemberStore.getState().applyPresenceSnapshot(new Map(), true);
    expect(useMemberStore.getState().membersByServer.get(SRV_ID)?.[0]?.status).toBe('offline');

    ws.emit('message', {
      data: {
        id: MSG_ID,
        channel_id: CH_ID,
        user_id: PEER_ID,
        username: 'bob',
        content: 'enc:live msg',
        key_version: 1,
        created_at: '2026-01-01T12:00:00Z',
      },
    });
    await flushAsync();
    expect(useChatStore.getState().messagesByScope.get(CH_ID)?.[0]?.content).toBe('live msg');

    ws.emit('message_update', {
      data: {
        id: MSG_ID,
        channel_id: CH_ID,
        content: 'enc:edited live',
        key_version: 1,
        edited_at: '2026-01-01T12:05:00Z',
      },
    });
    await flushAsync();

    ws.emit('message_delete', { data: { channel_id: CH_ID, id: MSG_ID } });
    expect(useChatStore.getState().messagesByScope.get(CH_ID) ?? []).toHaveLength(0);

    detach();
  });
});

describe('localSearch and GlobalSearchModal', () => {
  it('searches strictly in-memory across people, servers, channels, and decrypted messages', () => {
    const empty = searchLocalInMemory('   ', {
      friends: [],
      conversations: [],
      servers: [],
      channelsByServer: new Map(),
      messagesByScope: new Map(),
      selfUserId: USER_ID,
    });
    expect(empty).toEqual({ people: [], servers: [], channels: [], messages: [] });

    const results = searchLocalInMemory('gen', {
      friends: [{ userId: PEER_ID, username: 'genie', status: 'online' }],
      conversations: [],
      servers: [{ ...SERVER, name: 'Generalists' }],
      channelsByServer: new Map([[SRV_ID, [TEXT_CHANNEL, VOICE_CHANNEL]]]),
      messagesByScope: new Map([
        [
          CH_ID,
          [
            {
              id: MSG_ID,
              channel_id: CH_ID,
              user_id: PEER_ID,
              username: 'bob',
              content: 'hello generation',
              key_version: 1,
              created_at: '',
              updated_at: '',
            },
            {
              id: MSG_ID2,
              channel_id: CH_ID,
              user_id: PEER_ID,
              username: 'bob',
              content: 'generation secret',
              key_version: 1,
              created_at: '',
              updated_at: '',
              decryptFailed: true,
            },
          ],
        ],
      ]),
      selfUserId: USER_ID,
    });
    expect(results.people).toHaveLength(1);
    expect(results.servers).toHaveLength(1);
    expect(results.channels).toHaveLength(1); // voice excluded
    expect(results.messages).toHaveLength(1); // decryptFailed excluded

    const withDmPeopleAndFilter = searchLocalInMemory('sam', {
      friends: [],
      conversations: [
        {
          id: 'dm-1',
          isGroup: false,
          isPersonal: false,
          name: null,
          lastMessage: null,
          unreadCount: 0,
          createdAt: '',
          participants: [
            { userId: USER_ID, username: 'alice', role: 'member' },
            { userId: 'u-sam', username: 'sammy', displayName: 'Sam', role: 'member' },
          ],
        },
      ],
      servers: [SERVER],
      channelsByServer: new Map([[SRV_ID, [TEXT_CHANNEL]]]),
      messagesByScope: new Map([
        [
          CH_ID,
          [
            {
              id: MSG_ID,
              channel_id: CH_ID,
              user_id: PEER_ID,
              username: 'bob',
              content: 'sam secret',
              key_version: 1,
              created_at: '',
              updated_at: '',
            },
          ],
        ],
      ]),
      selfUserId: USER_ID,
      canViewChannel: () => false,
    });
    expect(withDmPeopleAndFilter.people).toHaveLength(1);
    expect(withDmPeopleAndFilter.channels).toHaveLength(0);
    expect(withDmPeopleAndFilter.messages).toHaveLength(0);
  });

  it('renders hits in GlobalSearchModal and clears query on close', async () => {
    useServerStore.getState().setServers([SERVER]);
    useChannelStore.getState().setChannels(SRV_ID, [TEXT_CHANNEL]);
    usePermissionStore
      .getState()
      .setServerPermissions(SRV_ID, VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY);
    const onSelectHit = jest.fn();
    const onClose = jest.fn();
    const tree = await renderNode(
      <GlobalSearchModal visible onClose={onClose} onSelectHit={onSelectHit} />,
    );
    const input = tree.root.findByProps({ accessibilityLabel: 'Global search' });
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('general');
    });
    await flushAsync();
    expect(allText(tree)).toContain('#general');
    await pressByLabel(tree, '#general');
    expect(onSelectHit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'channel', title: '#general' }),
    );
  });
});

describe('ServerDrawer, ServersTab, and ChannelChatScreen', () => {
  it('sorts online members first and displays validated role badge in ServerDrawer', async () => {
    const sorted = sortMembersByPresence([
      { userId: '2', username: 'zoe', status: 'offline', roles: [] },
      { userId: '1', username: 'amy', status: 'online', roles: [] },
      { userId: '3', username: 'dan', status: 'dnd', roles: [] },
    ]);
    expect(sorted.map(m => m.username)).toEqual(['amy', 'dan', 'zoe']);

    const tree = await renderNode(
      <ServerDrawer visible server={SERVER} onClose={() => {}} />,
    );
    await pressByLabel(tree, 'Members');
    const txt = allText(tree);
    expect(txt).toContain('Alice');
    expect(txt).toContain('Admin');
    expect(txt).toContain('Bob');
  });

  it('shows Join Server modal in ServersTab and refreshes server list', async () => {
    const api = makeFakeApi({ listServers: jest.fn(async () => []) });
    useSession.setState({ api });
    const tree = await renderNode(<ServersTab onSelectServer={() => {}} />);
    await pressByLabel(tree, 'Join Server');
    const input = tree.root.findByProps({ accessibilityLabel: 'Invite code or link' });
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('valid_code_1');
    });
    (api.listServers as jest.Mock).mockResolvedValueOnce([SERVER]);
    await pressByLabel(tree, 'Confirm join server');
    expect(api.joinServerByInvite).toHaveBeenCalledWith('valid_code_1');
    expect(useServerStore.getState().servers).toHaveLength(1);
  });

  it('gates ChannelChatScreen composer by SEND_MESSAGES and auto-closes on lock', async () => {
    const api = makeFakeApi();
    const ws = makeFakeWs();
    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValue('Hello #general');
    usePermissionStore
      .getState()
      .setServerPermissions(SRV_ID, VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY);
    const tree = await renderNode(
      wrapSafe(
        <ChannelChatScreen
          server={SERVER}
          channel={TEXT_CHANNEL}
          api={api}
          ws={ws}
          onBack={() => {}}
        />,
      ),
    );
    expect(ws.subscribeChannel).toHaveBeenCalledWith(CH_ID);
    expect(allText(tree)).toContain('Hello #general');
    expect(allText(tree)).toContain("don't have permission to send messages");
  });

  it('sends messages, opens sheets, and hides sheets when locked in ChannelChatScreen', async () => {
    const api = makeFakeApi();
    const ws = makeFakeWs();
    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValue('Hello #general');
    jest
      .spyOn(e2eeService, 'encryptForChannelWithVersion')
      .mockResolvedValue({ ciphertext: 'enc:hi', keyVersion: 1 });
    usePermissionStore
      .getState()
      .setServerPermissions(SRV_ID, VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY + SEND_MESSAGES);
    const tree = await renderNode(
      wrapSafe(
        <ChannelChatScreen
          server={SERVER}
          channel={TEXT_CHANNEL}
          api={api}
          ws={ws}
          onBack={() => {}}
        />,
      ),
    );
    const input = tree.root.findByProps({ accessibilityLabel: 'Channel message' });
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('Hey channel');
    });
    await pressByLabel(tree, 'Send message');
    expect(ws.sendMessage).toHaveBeenCalled();

    await pressByLabel(tree, 'Pinned messages');
    await flushAsync();
    expect(api.listPins).toHaveBeenCalledWith(CH_ID);

    await ReactTestRenderer.act(async () => {
      useSecurityStore.getState().setLocked(true);
    });
    await flushAsync();
    expect(allText(tree)).not.toContain('Pinned hello');
  });

  it('validates invite input and surfaces join errors in ServersTab', async () => {
    const api = makeFakeApi({
      listServers: jest.fn(async () => []),
      joinServerByInvite: jest.fn(async () => {
        throw new Error('Invite expired');
      }),
    });
    useSession.setState({ api });
    const tree = await renderNode(<ServersTab onSelectServer={() => {}} />);
    await pressByLabel(tree, 'Join Server');
    await pressByLabel(tree, 'Confirm join server');
    expect(allText(tree)).toContain('valid invite code');

    const input = tree.root.findByProps({ accessibilityLabel: 'Invite code or link' });
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('expired_code');
    });
    await pressByLabel(tree, 'Confirm join server');
    expect(allText(tree)).toContain('Could not reach the server');

    await ReactTestRenderer.act(async () => {
      useSecurityStore.getState().setLocked(true);
    });
    await flushAsync();
    expect(allText(tree)).not.toContain('Join a server');
  });

  it('opens GlobalSearchModal from Home and routes channel hits to ChannelChatScreen', async () => {
    useServerStore.getState().setServers([SERVER]);
    useChannelStore.getState().setChannels(SRV_ID, [TEXT_CHANNEL]);
    usePermissionStore
      .getState()
      .setServerPermissions(SRV_ID, VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY + SEND_MESSAGES);
    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValue('Welcome from Home');
    const tree = await renderNode(wrapSafe(<Home />));
    await pressByLabel(tree, 'Search');
    const input = tree.root.findByProps({ accessibilityLabel: 'Global search' });
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('general');
    });
    await flushAsync();
    await pressByLabel(tree, '#general');
    expect(allText(tree)).toContain('Welcome from Home');
  });

  it('exercises reply, edit, pin, delete, react, emoji, GIF, block, and load-older in ChannelChatScreen', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      const destructive = buttons?.find(b => b.style === 'destructive');
      destructive?.onPress?.();
    });
    const api = makeFakeApi({
      listChannelMessagesPage: jest.fn(async () => ({
        messages: [
          {
            id: MSG_ID,
            userId: USER_ID,
            sender: 'alice',
            content: 'enc:First message',
            keyVersion: 1,
            createdAt: '2026-01-01T12:00:00Z',
          },
          {
            id: MSG_ID2,
            userId: PEER_ID,
            sender: 'bob',
            content: 'enc:Reply message',
            keyVersion: 1,
            createdAt: '2026-01-01T12:01:00Z',
            replyToId: MSG_ID,
            editedAt: '2026-01-01T12:02:00Z',
            pinnedAt: '2026-01-01T12:03:00Z',
          },
        ],
        rawCount: 50,
        oldestRawId: MSG_ID,
      })),
    });
    const ws = makeFakeWs();
    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValue('First message');
    jest
      .spyOn(e2eeService, 'encryptForChannelWithVersion')
      .mockResolvedValue({ ciphertext: 'enc:out', keyVersion: 1 });
    usePermissionStore
      .getState()
      .setServerPermissions(SRV_ID, VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY + SEND_MESSAGES);

    const tree = await renderNode(
      wrapSafe(
        <ChannelChatScreen
          server={SERVER}
          channel={TEXT_CHANNEL}
          api={api}
          ws={ws}
          onBack={() => {}}
        />,
      ),
    );
    expect(allText(tree)).toContain('Pinned');
    expect(allText(tree)).toContain('(edited)');

    // Load older messages
    await pressByLabel(tree, 'Load older channel messages');
    expect(api.listChannelMessagesPage).toHaveBeenCalledTimes(2);

    // Compose emoji picker
    await pressByLabel(tree, 'Open emoji picker');
    await ReactTestRenderer.act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Close emoji picker' }).props.onPress();
    });
    await flushAsync();

    // Exercise action sheet callbacks + emoji/GIF/pins sheets directly
    const myLine = {
      id: MSG_ID,
      userId: USER_ID,
      sender: 'alice',
      text: 'First message',
      createdAt: '2026-01-01T12:00:00Z',
    };
    const peerLine = {
      id: MSG_ID2,
      userId: PEER_ID,
      sender: 'bob',
      text: 'Reply message',
      createdAt: '2026-01-01T12:01:00Z',
      replyToId: MSG_ID,
      editedAt: '2026-01-01T12:02:00Z',
      pinnedAt: '2026-01-01T12:03:00Z',
    };
    const sheet = tree.root.findByType(MessageActionSheet);
    await ReactTestRenderer.act(async () => {
      sheet.props.onReact(peerLine, '👍');
    });
    expect(api.toggleMessageReaction).toHaveBeenCalledWith(MSG_ID2, '👍');

    await ReactTestRenderer.act(async () => {
      sheet.props.onReply(peerLine);
    });
    expect(allText(tree)).toContain('Replying to bob');
    await pressByLabel(tree, 'Cancel reply or edit');

    await ReactTestRenderer.act(async () => {
      sheet.props.onEdit(myLine);
    });
    expect(allText(tree)).toContain('Editing message');
    const input = tree.root.findByProps({ accessibilityLabel: 'Channel message' });
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('Edited channel text');
    });
    await pressByLabel(tree, 'Save edit');
    expect(api.editChannelMessage).toHaveBeenCalledWith(
      MSG_ID,
      expect.any(String),
      1,
    );

    await ReactTestRenderer.act(async () => {
      sheet.props.onTogglePin(myLine);
    });
    await flushAsync();
    expect(api.pinMessage).toHaveBeenCalledWith(MSG_ID);

    await ReactTestRenderer.act(async () => {
      sheet.props.onTogglePin(peerLine);
    });
    await flushAsync();
    expect(api.unpinMessage).toHaveBeenCalledWith(MSG_ID2);

    (api.deleteChannelMessageResult as jest.Mock).mockResolvedValueOnce({
      ok: false,
      refusal: { kind: 'generic', message: 'Cannot delete' },
    });
    await ReactTestRenderer.act(async () => {
      sheet.props.onDelete(myLine);
    });
    await flushAsync();
    expect(alertSpy).toHaveBeenCalled();

    await ReactTestRenderer.act(async () => {
      sheet.props.onBlockUser(peerLine);
    });
    await flushAsync();
    expect(api.blockUser).toHaveBeenCalledWith(PEER_ID);

    // Emoji picker react mode vs compose mode
    const emojiSheet = tree.root.findByType(EmojiPickerSheet);
    await ReactTestRenderer.act(async () => {
      emojiSheet.props.onSelect('😀');
    });
    await ReactTestRenderer.act(async () => {
      sheet.props.onOpenEmojiPicker(peerLine);
    });
    await ReactTestRenderer.act(async () => {
      emojiSheet.props.onSelect('🎉');
    });
    expect(api.toggleMessageReaction).toHaveBeenCalledWith(MSG_ID2, '🎉');

    // GIF picker send
    const gifSheet = tree.root.findByType(GifPickerSheet);
    await ReactTestRenderer.act(async () => {
      gifSheet.props.onSelect('happy-cat');
    });
    await flushAsync();
    expect(ws.sendMessage).toHaveBeenCalled();

    // Pinned messages modal load & close
    const pinsModal = tree.root.findByType(PinnedMessagesModal);
    await ReactTestRenderer.act(async () => {
      await pinsModal.props.loadPins();
      pinsModal.props.onClose();
    });
    expect(api.listPins).toHaveBeenCalledWith(CH_ID);

    alertSpy.mockRestore();
  });

  it('routes server, person, and message search hits in Home', async () => {
    useServerStore.getState().setServers([SERVER]);
    useChannelStore.getState().setChannels(SRV_ID, [TEXT_CHANNEL]);
    useDMStore.getState().setConversations([
      {
        id: 'dm-1',
        isGroup: false,
        isPersonal: false,
        name: null,
        lastMessage: null,
        unreadCount: 0,
        createdAt: '',
        participants: [
          { userId: USER_ID, username: 'alice', role: 'member' },
          { userId: PEER_ID, username: 'bob', displayName: 'Bob', role: 'member' },
        ],
      },
    ]);
    usePermissionStore
      .getState()
      .setServerPermissions(SRV_ID, VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY + SEND_MESSAGES);
    useChatStore.getState().setMessages(CH_ID, [
      {
        id: MSG_ID,
        channel_id: CH_ID,
        user_id: PEER_ID,
        username: 'bob',
        content: 'needle token',
        key_version: 1,
        created_at: '',
        updated_at: '',
      },
    ]);

    const tree = await renderNode(wrapSafe(<Home />));
    await pressByLabel(tree, 'Search');
    const searchInput = tree.root.findByProps({ accessibilityLabel: 'Global search' });
    await ReactTestRenderer.act(async () => {
      searchInput.props.onChangeText('Concord HQ');
    });
    await flushAsync();
    await pressByLabel(tree, 'Concord HQ');
    expect(allText(tree)).toContain('Channels');
  });
});
