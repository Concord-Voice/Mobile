/* eslint-disable no-bitwise -- combining RBAC permission bitfield flags */
import type { ReactElement } from 'react';
import { AccessibilityInfo, Alert, Linking } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ReactTestRenderer from 'react-test-renderer';
import type { ConcordApi, DmEncrypted } from '../core/ConcordApi';
import { type ChatLine, Conversation } from '../state/conversation';
import { useSession } from '../state/session';
import { useChannelStore } from '../stores/channelStore';
import { useChatStore } from '../stores/chatStore';
import { useDMStore } from '../stores/dmStore';
import { useDraftMessageStore } from '../stores/draftMessageStore';
import { useFriendStore } from '../stores/friendStore';
import { usePermissionStore } from '../stores/permissionStore';
import { useServerStore } from '../stores/serverStore';
import { useUIStore } from '../stores/uiStore';
import type { Channel } from '../types/chat';
import type { ServerWithRole } from '../types/server';
import { AlertsTab } from '../ui/AlertsTab';
import { Chat } from '../ui/Chat';
import { MessageMarkdown } from '../ui/components/MessageMarkdown';
import { Home } from '../ui/Home';
import { ServerDrawer } from '../ui/ServerDrawer';
import { READ_MESSAGE_HISTORY, VIEW_TEXT_CHANNELS } from '../utils/permissions';

let mounted: ReactTestRenderer.ReactTestRenderer | null = null;
const initialSession = useSession.getState();

function collectText(node: ReactTestRenderer.ReactTestInstance | string): string {
  if (typeof node === 'string') return node;
  return node.children.map(collectText).join(' ');
}

function allText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return collectText(tree.root);
}

async function renderNode(
  element: ReactElement,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(element);
    await new Promise<void>(resolve => setImmediate(resolve));
  });
  mounted = tree;
  return tree;
}

async function pressByLabel(
  tree: ReactTestRenderer.ReactTestRenderer,
  label: string,
) {
  const btn = tree.root.findAll(
    n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];
  expect(btn).toBeDefined();
  await ReactTestRenderer.act(async () => {
    btn.props.onPress();
    await new Promise<void>(resolve => setImmediate(resolve));
  });
}

const TEST_SERVER: ServerWithRole = {
  id: 'srv-1',
  name: 'Concord HQ',
  owner_id: 'owner-1',
  role: 'member',
  member_count: 2,
  online_count: 1,
  allow_embedded_content: true,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

const TEXT_CHANNEL: Channel = {
  id: 'ch-text',
  server_id: 'srv-1',
  name: 'general',
  type: 'text',
  position: 0,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

const VOICE_CHANNEL: Channel = {
  id: 'ch-voice',
  server_id: 'srv-1',
  name: 'lounge',
  type: 'voice',
  position: 1,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

beforeEach(() => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  useChannelStore.getState().reset();
  useChatStore.getState().reset();
  useDMStore.getState().reset();
  useDraftMessageStore.getState().reset();
  useFriendStore.getState().reset();
  usePermissionStore.getState().reset();
  useServerStore.getState().reset();
  useUIStore.getState().reset();
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    mounted?.unmount();
  });
  mounted = null;
  useSession.setState(initialSession);
  jest.restoreAllMocks();
});

describe('#199 PR 1 — MessageMarkdown', () => {
  it('renders formatted blocks, mentions, and HTTPS links with confirmation prompt', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const openUrlSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const mentionContext = {
      members: new Map([['alice', 'u-1']]),
      displayNames: new Map(),
      roles: new Map(),
    };
    const tree = await renderNode(
      <MessageMarkdown
        text={
          'Hello **bold** *italic* ~~old~~ `code` @alice https://concordvoice.com/docs.\n```ts\nconst x = 1;\n```'
        }
        mentionContext={mentionContext}
      />,
    );
    const text = allText(tree);
    expect(text).toContain('bold');
    expect(text).toContain('italic');
    expect(text).toContain('old');
    expect(text).toContain('code');
    expect(text).toContain('@alice');
    expect(text).toContain('const x = 1;');

    const link = tree.root.findByProps({ accessibilityRole: 'link' });
    expect(link.props.children).toBe('https://concordvoice.com/docs');
    await ReactTestRenderer.act(async () => {
      link.props.onPress();
    });
    expect(alertSpy).toHaveBeenCalledWith(
      'Open external link?',
      'concordvoice.com\nhttps://concordvoice.com/docs',
      expect.any(Array),
    );
    const buttons = alertSpy.mock.calls[0][2] ?? [];
    buttons[1]?.onPress?.();
    expect(openUrlSpy).toHaveBeenCalledWith('https://concordvoice.com/docs');
  });

  it('rejects userinfo URLs, overlong URLs, and handles @ in paths cleanly', async () => {
    const longUrl = `https://example.com/${'a'.repeat(2100)}`;
    const tree = await renderNode(
      <MessageMarkdown
        text={`https://concordvoice.com@evil.example/phish ${longUrl} https://youtube.com/@handle`}
      />,
    );
    const links = tree.root.findAll(
      n => typeof n.type === 'string' && n.props.accessibilityRole === 'link',
    );
    expect(links).toHaveLength(1);
    expect(links[0].props.children).toBe('https://youtube.com/@handle');
  });

  it('preserves balanced parens in HTTPS URLs and handles unmatched * markers in linear time', async () => {
    const unmatched = 'a * b '.repeat(500);
    const tree = await renderNode(
      <MessageMarkdown
        text={`(see https://en.wikipedia.org/wiki/Function_(mathematics)) ${unmatched}`}
      />,
    );
    const links = tree.root.findAll(
      n => typeof n.type === 'string' && n.props.accessibilityRole === 'link',
    );
    expect(links).toHaveLength(1);
    expect(links[0].props.children).toBe(
      'https://en.wikipedia.org/wiki/Function_(mathematics)',
    );
  });

  it('does not linkify non-HTTPS URLs and falls back safely for control characters', async () => {
    const tree = await renderNode(
      <MessageMarkdown text="http://insecure.example javascript:alert(1)" />,
    );
    expect(
      tree.root.findAll(n => n.props.accessibilityRole === 'link'),
    ).toHaveLength(0);

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const controlTree = await renderNode(
      <MessageMarkdown text={'bad\u0007control'} />,
    );
    expect(allText(controlTree)).toContain('bad');
  });
});

describe('#199 PR 1 — Conversation.loadOlder()', () => {
  it('prepends deduplicated older pages without calling markDmRead', async () => {
    const markDmRead = jest.fn().mockResolvedValue(undefined);
    const dmHistory = jest.fn<Promise<DmEncrypted[]>, [string, { before?: string; limit?: number }?]>();
    const olderPage: DmEncrypted[] = [
      {
        id: 'm-1',
        userId: 'peer',
        sender: 'Alice',
        content: 'cipher-1',
        keyVersion: 1,
        createdAt: '2026-12-26T09:00:00.000Z',
        attachments: [],
      },
      {
        id: 'm-2',
        userId: 'peer',
        sender: 'Alice',
        content: 'cipher-2',
        keyVersion: 1,
        createdAt: '2026-12-26T09:01:00.000Z',
        attachments: [],
      },
    ];
    dmHistory.mockResolvedValueOnce(olderPage);

    const api = {
      wsReconnect: { active: true },
      markDmRead,
      dmHistory,
      getCollectionCapabilities: jest
        .fn()
        .mockResolvedValue({ collectionPagesV1: false }),
    } as unknown as ConcordApi;

    const conv = new Conversation(api, 'id-handle' as never, 'dm-1', 'me');
    conv.hasOlder = true;
    conv.lines = [
      {
        id: 'm-2',
        userId: 'peer',
        sender: 'Alice',
        text: 'existing-2',
        createdAt: '2026-12-26T09:01:00.000Z',
      },
      {
        id: 'm-3',
        userId: 'peer',
        sender: 'Alice',
        text: 'unreadable-head',
        unreadable: true,
        createdAt: '2026-12-26T09:02:00.000Z',
      },
    ];
    // Stub decrypt so test stays pure JS without native crypto.
    (conv as unknown as { decrypt: (m: DmEncrypted) => Promise<ChatLine> }).decrypt =
      async m => ({
        id: m.id,
        userId: m.userId,
        sender: m.sender,
        text: `plain-${m.id}`,
        createdAt: m.createdAt,
      });

    const loaded = await conv.loadOlder();
    expect(loaded).toBe(true);
    expect(dmHistory).toHaveBeenCalledWith('dm-1', { before: 'm-2', limit: 50 });
    expect(conv.lines.map(l => l.id)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(conv.hasOlder).toBe(false);
    expect(markDmRead).not.toHaveBeenCalled();
  });

  it('keeps hasOlder true and advances oldestCursor using rawCount when server-authored rows are filtered', async () => {
    const markDmRead = jest.fn().mockResolvedValue(undefined);
    const dmHistoryPage = jest.fn().mockResolvedValueOnce({
      messages: [
        {
          id: 'm-1',
          userId: 'peer',
          sender: 'Alice',
          content: 'cipher-1',
          keyVersion: 1,
          createdAt: '2026-12-26T09:00:00.000Z',
          attachments: [],
        },
      ],
      rawCount: 50,
      oldestRawId: 'raw-oldest',
    });

    const api = {
      wsReconnect: { active: true },
      markDmRead,
      dmHistoryPage,
      dmHistory: jest.fn(),
      getCollectionCapabilities: jest
        .fn()
        .mockResolvedValue({ collectionPagesV1: false }),
    } as unknown as ConcordApi;

    const conv = new Conversation(api, 'id-handle' as never, 'dm-1', 'me');
    conv.hasOlder = true;
    conv.lines = [
      {
        id: 'm-2',
        userId: 'peer',
        sender: 'Alice',
        text: 'existing-2',
        createdAt: '2026-12-26T09:01:00.000Z',
      },
    ];
    (conv as unknown as { decrypt: (m: DmEncrypted) => Promise<ChatLine> }).decrypt =
      async m => ({
        id: m.id,
        userId: m.userId,
        sender: m.sender,
        text: `plain-${m.id}`,
        createdAt: m.createdAt,
      });

    const loaded = await conv.loadOlder();
    expect(loaded).toBe(true);
    expect(conv.hasOlder).toBe(true);
    expect(markDmRead).not.toHaveBeenCalled();

    dmHistoryPage.mockResolvedValueOnce({
      messages: [],
      rawCount: 1,
      oldestRawId: 'raw-oldest',
    });
    const loadedMore = await conv.loadOlder();
    expect(loadedMore).toBe(false);
    expect(dmHistoryPage).toHaveBeenLastCalledWith('dm-1', {
      before: 'raw-oldest',
      limit: 50,
    });
    expect(conv.hasOlder).toBe(false);
  });
});

describe('#199 PR 1 — Chat grouping, pagination trigger, and in-memory drafts', () => {
  it('groups repeated messages, renders edited tag, loads older, and persists draft in memory', async () => {
    useDraftMessageStore.getState().setDraft('dm-1', 'saved draft');
    const loadOlder = jest.fn().mockResolvedValue(true);
    const send = jest.fn().mockRejectedValueOnce(new Error('offline'));
    const fakeConv = {
      lines: [
        {
          id: 'l-1',
          userId: 'peer',
          sender: 'Alice',
          text: 'First **bold**',
          createdAt: '2026-12-26T10:00:00.000Z',
        },
        {
          id: 'l-2',
          userId: 'peer',
          sender: 'Alice',
          text: 'Second line',
          createdAt: '2026-12-26T10:02:00.000Z',
          editedAt: '2026-12-26T10:03:00.000Z',
        },
      ] as ChatLine[],
      dropped: false,
      hasOlder: true,
      loadingOlder: false,
      onChange: null as (() => void) | null,
      start: jest.fn().mockResolvedValue(undefined),
      send,
      close: jest.fn(),
      openAttachment: jest.fn(),
      loadOlder,
    };

    const api = {
      loadGifsAutomatically: jest.fn().mockResolvedValue(false),
    } as unknown as ConcordApi;
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api,
      identity: 'id' as never,
    });

    const tree = await renderNode(
      <SafeAreaProvider>
        <Chat
          dm={{
            id: 'dm-1',
            title: 'Alice',
            unreadCount: 0,
            lastActivity: '2026-12-26T10:02:00.000Z',
          }}
          onBack={jest.fn()}
          open={() => fakeConv}
        />
      </SafeAreaProvider>,
    );

    const rendered = allText(tree);
    expect(rendered).toContain('First');
    expect(rendered).toContain('bold');
    expect(rendered).toContain('(edited)');

    // Draft restored from in-memory store
    const input = tree.root.findByProps({ accessibilityLabel: 'Message' });
    expect(input.props.value).toBe('saved draft');

    // Load older button triggers pagination
    await pressByLabel(tree, 'Load older messages');
    expect(loadOlder).toHaveBeenCalledTimes(1);

    // Failed send restores draft into store & composer
    await pressByLabel(tree, 'Send');
    expect(send).toHaveBeenCalledWith('saved draft');
    expect(useDraftMessageStore.getState().getDraft('dm-1')).toBe('saved draft');
  });
});

describe('#199 PR 1 — ServerDrawer RBAC and Home channel selection', () => {
  it('blocks voice, RBAC-denied, and unhandled channels inline without closing', async () => {
    useChannelStore.getState().setChannels('srv-1', [TEXT_CHANNEL, VOICE_CHANNEL]);
    usePermissionStore.getState().setServerPermissions('srv-1', 0n);
    const onClose = jest.fn();

    const tree = await renderNode(
      <ServerDrawer visible server={TEST_SERVER} onClose={onClose} />,
    );

    await pressByLabel(tree, 'Voice channel lounge');
    expect(allText(tree)).toContain('Voice channels are not available on mobile yet.');
    expect(onClose).not.toHaveBeenCalled();

    await pressByLabel(tree, 'Text channel general');
    expect(allText(tree)).toContain("You don't have permission to view #general.");
    expect(onClose).not.toHaveBeenCalled();

    // Grant permission, still missing callback -> explains why and stays open
    await ReactTestRenderer.act(async () => {
      usePermissionStore
        .getState()
        .setServerPermissions('srv-1', VIEW_TEXT_CHANNELS | READ_MESSAGE_HISTORY);
    });
    await pressByLabel(tree, 'Text channel general');
    expect(allText(tree)).toContain('Unable to open #general right now.');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('hydrates server permissions on-demand before allowing channel selection', async () => {
    useChannelStore.getState().setChannels('srv-1', [TEXT_CHANNEL]);
    const getServerPermissions = jest
      .fn()
      .mockResolvedValue(VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY);
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { getServerPermissions } as unknown as ConcordApi,
    });
    const onClose = jest.fn();
    const onSelectChannel = jest.fn(() => ({ ok: true as const }));

    const tree = await renderNode(
      <ServerDrawer
        visible
        server={TEST_SERVER}
        onClose={onClose}
        onSelectChannel={onSelectChannel}
      />,
    );
    await ReactTestRenderer.act(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    expect(getServerPermissions).toHaveBeenCalledWith('srv-1');

    await pressByLabel(tree, 'Text channel general');
    expect(onSelectChannel).toHaveBeenCalledWith('ch-text');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('fails closed with a clear message when server permissions cannot be loaded', async () => {
    useChannelStore.getState().setChannels('srv-1', [TEXT_CHANNEL]);
    const getServerPermissions = jest
      .fn()
      .mockRejectedValue(new Error('network down'));
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { getServerPermissions } as unknown as ConcordApi,
    });
    const onClose = jest.fn();
    const onSelectChannel = jest.fn();

    const tree = await renderNode(
      <ServerDrawer
        visible
        server={TEST_SERVER}
        onClose={onClose}
        onSelectChannel={onSelectChannel}
      />,
    );
    await ReactTestRenderer.act(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    expect(allText(tree)).toContain("Couldn't load permissions for this server.");

    await pressByLabel(tree, 'Text channel general');
    expect(allText(tree)).toContain("Permissions for this server haven't loaded yet.");
    expect(onSelectChannel).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('fetches channel overrides and blocks a channel denied at channel level', async () => {
    useChannelStore.getState().setChannels('srv-1', [TEXT_CHANNEL]);
    usePermissionStore
      .getState()
      .setServerPermissions('srv-1', VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY);
    const getChannelPermissions = jest.fn().mockResolvedValue(0n);
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { getChannelPermissions } as unknown as ConcordApi,
    });
    const onClose = jest.fn();
    const onSelectChannel = jest.fn();

    const tree = await renderNode(
      <ServerDrawer
        visible
        server={TEST_SERVER}
        onClose={onClose}
        onSelectChannel={onSelectChannel}
      />,
    );
    await pressByLabel(tree, 'Text channel general');
    await ReactTestRenderer.act(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    expect(getChannelPermissions).toHaveBeenCalledWith('ch-text');
    expect(allText(tree)).toContain("You don't have permission to view #general.");
    expect(onSelectChannel).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('fetches channel overrides and allows a channel granted over a server-level deny', async () => {
    useChannelStore.getState().setChannels('srv-1', [TEXT_CHANNEL]);
    usePermissionStore.getState().setServerPermissions('srv-1', 0n);
    const getChannelPermissions = jest
      .fn()
      .mockResolvedValue(VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY);
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { getChannelPermissions } as unknown as ConcordApi,
    });
    const onClose = jest.fn();
    const onSelectChannel = jest.fn(() => ({ ok: true as const }));

    const tree = await renderNode(
      <ServerDrawer
        visible
        server={TEST_SERVER}
        onClose={onClose}
        onSelectChannel={onSelectChannel}
      />,
    );
    await pressByLabel(tree, 'Text channel general');
    await ReactTestRenderer.act(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    expect(getChannelPermissions).toHaveBeenCalledWith('ch-text');
    expect(onSelectChannel).toHaveBeenCalledWith('ch-text');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opens a permitted text channel from Home via ServerDrawer', async () => {
    useServerStore.getState().setServers([TEST_SERVER]);
    useChannelStore.getState().setChannels('srv-1', [TEXT_CHANNEL]);
    usePermissionStore
      .getState()
      .setServerPermissions('srv-1', VIEW_TEXT_CHANNELS | READ_MESSAGE_HISTORY);
    useChatStore.getState().setMessages('ch-text', [
      {
        id: 'cm-1',
        channel_id: 'ch-text',
        user_id: 'u-1',
        username: 'alice',
        content: 'Welcome to #general',
        created_at: '2026-12-26T10:00:00.000Z',
        updated_at: '2026-12-26T10:00:00.000Z',
      },
    ]);
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: {
        listDmConversations: jest.fn().mockResolvedValue([]),
        listFriends: jest.fn().mockResolvedValue([]),
        listFriendRequests: jest
          .fn()
          .mockResolvedValue({ incoming: [], outgoing: [] }),
      } as unknown as ConcordApi,
    });

    const tree = await renderNode(
      <SafeAreaProvider>
        <Home />
      </SafeAreaProvider>,
    );

    const serversTab = tree.root.findAll(
      n => n.props.accessibilityRole === 'tab' && collectText(n).includes('Servers'),
    )[0];
    await ReactTestRenderer.act(async () => {
      serversTab.props.onPress();
      await new Promise<void>(resolve => setImmediate(resolve));
    });

    const serverBtn = tree.root.findAll(
      n => typeof n.props.onPress === 'function' && collectText(n).includes('Concord HQ'),
    )[0];
    await ReactTestRenderer.act(async () => {
      serverBtn.props.onPress();
      await new Promise<void>(resolve => setImmediate(resolve));
    });

    await pressByLabel(tree, 'Text channel general');
    expect(allText(tree)).toContain('general');
    expect(allText(tree)).toContain('Concord HQ');
    expect(allText(tree)).toContain('Welcome to #general');

    await pressByLabel(tree, 'Back to server');
    expect(allText(tree)).toContain('Servers');
  });
});

describe('#199 PR 1 — AlertsTab states across All, Mentions, and Unread', () => {
  it('shows pending friend requests with Accept/Decline and never lies on empty vs error', async () => {
    const respondFriendRequest = jest.fn().mockImplementation(async () => {
      listFriendRequests.mockResolvedValue({ incoming: [], outgoing: [] });
    });
    const listFriends = jest.fn().mockResolvedValue([]);
    const listFriendRequests = jest.fn().mockResolvedValue({
      incoming: [
        {
          id: 'req-1',
          fromUserId: 'u-2',
          fromUsername: 'bob',
          fromDisplayName: 'Bob',
          createdAt: '2026-12-26T00:00:00.000Z',
        },
      ],
      outgoing: [],
    });
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: {
        listFriends,
        listFriendRequests,
        respondFriendRequest,
      } as unknown as ConcordApi,
    });

    const tree = await renderNode(<AlertsTab />);
    expect(allText(tree)).toContain('Bob');
    expect(allText(tree)).not.toContain("You're all caught up");

    // Unread also shows pending request
    const unreadChip = tree.root.findAll(
      n => n.props.accessibilityRole === 'button' && collectText(n).includes('Unread'),
    )[0];
    await ReactTestRenderer.act(async () => {
      unreadChip.props.onPress();
    });
    expect(allText(tree)).toContain('Bob');

    // Mentions is genuinely empty -> shows caught-up copy
    const mentionsChip = tree.root.findAll(
      n => n.props.accessibilityRole === 'button' && collectText(n).includes('Mentions'),
    )[0];
    await ReactTestRenderer.act(async () => {
      mentionsChip.props.onPress();
    });
    expect(allText(tree)).toContain("You're all caught up");

    // Back to All and accept Bob
    const allChip = tree.root.findAll(
      n => n.props.accessibilityRole === 'button' && collectText(n).includes('All'),
    )[0];
    await ReactTestRenderer.act(async () => {
      allChip.props.onPress();
    });
    await pressByLabel(tree, 'Accept bob');
    expect(respondFriendRequest).toHaveBeenCalledWith('req-1', 'accept');
    expect(allText(tree)).toContain("You're all caught up");
  });

  it('shows error state with Retry on failed load (never caught up)', async () => {
    const listFriends = jest.fn().mockRejectedValueOnce(new Error('network down'));
    const listFriendRequests = jest.fn().mockResolvedValue({
      incoming: [],
      outgoing: [],
    });
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { listFriends, listFriendRequests } as unknown as ConcordApi,
    });

    const tree = await renderNode(<AlertsTab />);
    expect(allText(tree)).toContain("Couldn't load alerts");
    expect(allText(tree)).not.toContain("You're all caught up");

    // Retry succeeds and now genuinely shows caught up
    listFriends.mockResolvedValueOnce([]);
    await pressByLabel(tree, 'Retry loading alerts');
    expect(allText(tree)).toContain("You're all caught up");
  });

  it('resolves unread 1:1 DM participant name and keeps Retry beside stale alerts', async () => {
    useDMStore.getState().setConversations([
      {
        id: 'dm-1',
        name: null,
        isGroup: false,
        isPersonal: false,
        unreadCount: 2,
        lastMessage: null,
        participants: [
          { userId: 'me', username: 'me', displayName: 'Me' },
          { userId: 'peer-1', username: 'carol', displayName: 'Carol' },
        ],
        createdAt: '2026-12-26T09:00:00.000Z',
      },
    ]);
    const listFriends = jest.fn().mockRejectedValueOnce(new Error('network down'));
    const listFriendRequests = jest.fn().mockResolvedValue({
      incoming: [],
      outgoing: [],
    });
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { listFriends, listFriendRequests } as unknown as ConcordApi,
    });

    const tree = await renderNode(<AlertsTab />);
    expect(allText(tree)).toContain('Carol');
    expect(allText(tree)).not.toContain('Direct Message');

    listFriends.mockResolvedValueOnce([]);
    await pressByLabel(tree, 'Retry loading alerts');
    expect(listFriends).toHaveBeenCalledTimes(2);
  });
});
