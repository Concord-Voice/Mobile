import type { ReactElement } from 'react';
import * as ReactNative from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ReactTestRenderer from 'react-test-renderer';
import type { KeyHandle } from '../ConcordCrypto';
import { ConcordApi, type Fetch } from '../core/ConcordApi';
import { e2eeService } from '../e2ee/e2eeService';
import { dmPreviewCache } from '../services/dmPreviewCache';
import * as dmService from '../services/dmService';
import * as friendService from '../services/friendService';
import { useSession } from '../state/session';
import type { ChatLine } from '../state/conversation';
import { type DMConversation, useDMStore } from '../stores/dmStore';
import { useFriendStore } from '../stores/friendStore';
import { useSecurityStore } from '../stores/securityStore';
import { CreateGroupModal } from '../ui/CreateGroupModal';
import { FriendsView } from '../ui/FriendsView';
import { GroupInfoSheet } from '../ui/GroupInfoSheet';
import { MessagesTab } from '../ui/MessagesTab';
import { NewDmModal } from '../ui/NewDmModal';
import { Chat } from '../ui/Chat';

// Resolve React Native's lazy component exports when the suite loads. A cold
// coverage transform during the first act() can otherwise outlive its test.
const { AccessibilityInfo, Alert, FlatList, Modal, TextInput } = ReactNative;

const SELF_ID = '11111111-1111-4111-8111-111111111111';
const ALICE_ID = '22222222-2222-4222-8222-222222222222';
const BOB_ID = '33333333-3333-4333-8333-333333333333';
const CONV_ID = '44444444-4444-4444-8444-444444444444';
const GROUP_ID = '55555555-5555-4555-8555-555555555555';

const initialSession = useSession.getState();
let mounted: ReactTestRenderer.ReactTestRenderer | null = null;

function makeConv(overrides: Partial<DMConversation> = {}): DMConversation {
  return {
    id: CONV_ID,
    isGroup: false,
    isPersonal: false,
    name: null,
    participants: [
      { userId: SELF_ID, username: 'me', role: 'admin' },
      { userId: ALICE_ID, username: 'alice', displayName: 'Alice', role: 'member' },
    ],
    lastMessage: null,
    unreadCount: 0,
    createdAt: '2026-12-26T00:00:00.000Z',
    ...overrides,
  };
}

function makeGroup(overrides: Partial<DMConversation> = {}): DMConversation {
  return makeConv({
    id: GROUP_ID,
    isGroup: true,
    name: 'Core Team',
    createdBy: SELF_ID,
    ...overrides,
  });
}

function makeApi(): ConcordApi {
  return {
    userId: SELF_ID,
    apiOrigin: 'https://chat.concord.test',
    listDmConversations: jest.fn().mockResolvedValue([makeConv(), makeGroup()]),
    getDmConversation: jest.fn().mockResolvedValue(makeGroup()),
    openDmConversation: jest.fn().mockResolvedValue(makeConv()),
    openPersonalThread: jest.fn().mockResolvedValue(
      makeConv({
        id: '66666666-6666-4666-8666-666666666666',
        isPersonal: true,
        participants: [{ userId: SELF_ID, username: 'me' }],
      }),
    ),
    createGroupDm: jest.fn().mockResolvedValue(makeGroup()),
    updateGroupDm: jest.fn().mockResolvedValue(undefined),
    addGroupMember: jest.fn().mockResolvedValue(makeGroup()),
    removeGroupMember: jest.fn().mockResolvedValue(undefined),
    updateGroupMemberRole: jest.fn().mockResolvedValue(undefined),
    deleteGroupDm: jest.fn().mockResolvedValue(undefined),
    hideDmConversation: jest.fn().mockResolvedValue(undefined),
    searchUsers: jest.fn().mockResolvedValue([
      { id: BOB_ID, username: 'bob', displayName: 'Bob' },
    ]),
    listFriends: jest.fn().mockResolvedValue([
      { userId: ALICE_ID, username: 'alice', displayName: 'Alice', status: 'online' },
    ]),
    listFriendRequests: jest.fn().mockResolvedValue({
      incoming: [
        {
          id: 'req-in-1',
          fromUserId: BOB_ID,
          fromUsername: 'bob',
          fromDisplayName: 'Bob',
          createdAt: '2026-12-26T00:00:00.000Z',
        },
      ],
      outgoing: [
        {
          id: 'req-out-1',
          fromUserId: SELF_ID,
          fromUsername: 'me',
          toUserId: '77777777-7777-4777-8777-777777777777',
          toUsername: 'carol',
          createdAt: '2026-12-26T00:00:00.000Z',
        },
      ],
    }),
    sendFriendRequest: jest.fn().mockResolvedValue({
      id: 'req-new',
      status: 'pending',
      createdAt: '2026-12-26T00:00:00.000Z',
    }),
    respondFriendRequest: jest.fn().mockResolvedValue(undefined),
    removeFriend: jest.fn().mockResolvedValue(undefined),
    blockUser: jest.fn().mockResolvedValue(undefined),
    e2eeRawRequest: jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      retryAfter: null,
      data: { public_key: 'pk', key_version: 1 },
    }),
  } as unknown as ConcordApi;
}

async function renderNode(element: ReactElement) {
  await ReactTestRenderer.act(async () => {
    mounted = ReactTestRenderer.create(element);
    await Promise.resolve();
  });
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
  });
  return mounted as unknown as ReactTestRenderer.ReactTestRenderer;
}

function allText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType('Text' as never)
    .map(t => {
      const c = t.props.children;
      return Array.isArray(c) ? c.join('') : String(c ?? '');
    })
    .join('|');
}

async function pressByText(
  tree: ReactTestRenderer.ReactTestRenderer,
  label: string,
) {
  const btn = tree.root.findAll(
    n =>
      (n.props.accessibilityRole === 'button' ||
        n.props.accessibilityRole === 'tab') &&
      typeof n.props.onPress === 'function' &&
      n
        .findAllByType('Text' as never)
        .some(t => {
          const c = t.props.children;
          return (Array.isArray(c) ? c.join('') : String(c ?? '')) === label;
        }),
  )[0];
  expect(btn).toBeDefined();
  await ReactTestRenderer.act(async () => {
    await btn.props.onPress();
    await new Promise<void>(resolve => setImmediate(resolve));
  });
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
    await btn.props.onPress();
    await new Promise<void>(resolve => setImmediate(resolve));
  });
}

async function typeByLabel(
  tree: ReactTestRenderer.ReactTestRenderer,
  label: string,
  value: string,
  waitForSearch = false,
) {
  const input = tree.root
    .findAllByType(TextInput)
    .find(node => node.props.accessibilityLabel === label);
  if (!input) throw new Error(`Missing text input: ${label}`);
  await ReactTestRenderer.act(async () => {
    input.props.onChangeText(value);
    await new Promise<void>(resolve => setImmediate(resolve));
  });
  if (waitForSearch) {
    await ReactTestRenderer.act(async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 260));
      await new Promise<void>(resolve => setImmediate(resolve));
    });
  }
}

beforeEach(() => {
  useDMStore.getState().reset();
  useFriendStore.getState().reset();
  useSecurityStore.setState({ locked: false });
  dmPreviewCache.clear();
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  jest.spyOn(e2eeService, 'getChannelKeyMaterial').mockResolvedValue({
    channelKey: 'h' as never,
    keyVersion: 1,
  });
  jest.spyOn(e2eeService, 'createChannelRotationGuard').mockReturnValue({
    assertCurrent: () => {},
  });
  jest.spyOn(e2eeService, 'rotateDMKey').mockResolvedValue({
    ok: true,
    status: 200,
    retryAfter: null,
    data: {},
  });
  jest.spyOn(e2eeService, 'invalidateChannelKey').mockImplementation(() => {});
  jest.spyOn(e2eeService, 'revokeChannelAccess').mockImplementation(() => {});
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    mounted?.unmount();
  });
  mounted = null;
  useSession.setState(initialSession);
  useSecurityStore.setState({ locked: false });
  jest.restoreAllMocks();
});

describe('PR 2 DM, Group DM, and Friends UI', () => {
  async function renderMessages() {
    const api = makeApi();
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    const onOpen = jest.fn();

    const tree = await renderNode(<MessagesTab onOpenConversation={onOpen} />);
    return { api, onOpen, tree };
  }

  it('MessagesTab hydrates, filters and restores the conversation list', async () => {
    const { tree } = await renderMessages();
    expect(allText(tree)).toContain('Alice');
    expect(allText(tree)).toContain('Core Team');

    await typeByLabel(tree, 'Filter conversations', 'Core');
    expect(allText(tree)).toContain('Core Team');
    expect(allText(tree)).not.toContain('Alice');

    await typeByLabel(tree, 'Filter conversations', '');
    expect(allText(tree)).toContain('Alice');
  });

  it('opens Notes and hides a direct conversation', async () => {
    const { tree, api, onOpen } = await renderMessages();
    await pressByText(tree, 'Notes');
    expect(onOpen).toHaveBeenCalledTimes(1);

    const hideSpy = jest.spyOn(dmService, 'hideConversation');
    await pressByLabel(tree, 'Hide Alice');
    expect(hideSpy).toHaveBeenCalledWith(api, CONV_ID);
  });

  it('distinguishes plaintext previews from encrypted messages', async () => {
    const { tree } = await renderMessages();
    await ReactTestRenderer.act(async () => {
      useDMStore.getState().setConversations([
        makeConv({
          lastMessage: {
            content: 'plain',
            userId: ALICE_ID,
            createdAt: '2026-12-26T00:00:00.000Z',
            plaintextPreview: 'Hey there',
          },
          unreadCount: 3,
        }),
        makeGroup({
          lastMessage: {
            content: 'm1:env',
            userId: ALICE_ID,
            createdAt: '2026-12-26T00:00:00.000Z',
            keyVersion: 2,
          },
        }),
      ]);
      await Promise.resolve();
    });
    expect(allText(tree)).toContain('Hey there');
    expect(allText(tree)).toContain('Encrypted message');
  });

  it('opens both creation dialogs and switches to the hydrated Friends tab', async () => {
    const { tree } = await renderMessages();
    await pressByText(tree, '+ DM');
    await pressByLabel(tree, 'Close new message modal');

    await pressByText(tree, '+ Group');
    await pressByLabel(tree, 'Close create group modal');

    // Friends badge reflects incoming request hydrated when MessagesTab mounted.
    await pressByText(tree, 'Friends (1)');
    expect(allText(tree)).toContain('Add Friend');
  });

  it('NewDmModal searches users and opens a 1:1 DM', async () => {
    const api = makeApi();
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    useFriendStore.getState().setFriends([
      { userId: ALICE_ID, username: 'alice', displayName: 'Alice', status: 'online' },
    ]);
    const onClose = jest.fn();
    const onOpened = jest.fn();

    const tree = await renderNode(
      <NewDmModal visible onClose={onClose} onOpened={onOpened} />,
    );
    expect(allText(tree)).toContain('Alice');

    await typeByLabel(tree, 'Search users', 'bob', true);
    expect(allText(tree)).toContain('Bob');
    await pressByLabel(tree, 'Message Bob');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpened).toHaveBeenCalledTimes(1);
  });

  it('CreateGroupModal selects peers, names group, and creates it', async () => {
    const api = makeApi();
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    useFriendStore.getState().setFriends([
      { userId: ALICE_ID, username: 'alice', displayName: 'Alice', status: 'online' },
    ]);
    const onClose = jest.fn();
    const onCreated = jest.fn();

    const tree = await renderNode(
      <CreateGroupModal visible onClose={onClose} onCreated={onCreated} />,
    );
    await typeByLabel(tree, 'Group name', 'Weekend');
    await typeByLabel(tree, 'Search members', 'bob', true);
    await pressByLabel(tree, 'Select Bob');
    await pressByLabel(tree, 'Remove bob');
    await typeByLabel(tree, 'Search members', '');
    await pressByLabel(tree, 'Select Alice');
    expect(allText(tree)).toContain('1/9 selected');

    await pressByText(tree, 'Create Group');
    expect(api.createGroupDm).toHaveBeenCalledWith([ALICE_ID], 'Weekend');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('GroupInfoSheet supports admin rename, role toggle, add, kick, leave, and delete', async () => {
    const api = makeApi();
    const group = makeGroup();
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    useDMStore.getState().setConversations([group]);
    useFriendStore.getState().setFriends([
      { userId: BOB_ID, username: 'bob', displayName: 'Bob', status: 'online' },
    ]);
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      const destructive = buttons?.find(b => b.style === 'destructive');
      destructive?.onPress?.();
    });
    const onClose = jest.fn();
    const onLeftOrDeleted = jest.fn();

    const tree = await renderNode(
      <GroupInfoSheet
        visible
        conversation={group}
        onClose={onClose}
        onLeftOrDeleted={onLeftOrDeleted}
      />,
    );
    await typeByLabel(tree, 'Group name input', 'Renamed');
    await pressByText(tree, 'Save');
    expect(api.updateGroupDm).toHaveBeenCalledWith(GROUP_ID, 'Renamed');

    await pressByLabel(tree, 'Promote alice');
    expect(api.updateGroupMemberRole).toHaveBeenCalledWith(
      GROUP_ID,
      ALICE_ID,
      'admin',
    );

    await pressByLabel(tree, 'Add bob');
    expect(api.addGroupMember).toHaveBeenCalledWith(GROUP_ID, BOB_ID);

    await pressByLabel(tree, 'Remove alice');
    expect(api.removeGroupMember).toHaveBeenCalledWith(GROUP_ID, ALICE_ID);

    await typeByLabel(tree, 'Add member search', 'bob', true);
    expect(allText(tree)).toContain('@bob');

    await pressByText(tree, 'Leave Group');
    expect(api.removeGroupMember).toHaveBeenCalledWith(GROUP_ID, SELF_ID);

    await pressByText(tree, 'Delete Group');
    expect(alertSpy).toHaveBeenCalled();
    expect(api.deleteGroupDm).toHaveBeenCalledWith(GROUP_ID);
    expect(onLeftOrDeleted).toHaveBeenCalledTimes(2);
  });

  it('GroupInfoSheet hides admin controls for a demoted group creator', async () => {
    const api = makeApi();
    const demotedGroup = makeGroup({
      createdBy: SELF_ID,
      participants: [
        { userId: SELF_ID, username: 'me', role: 'member' },
        { userId: ALICE_ID, username: 'alice', displayName: 'Alice', role: 'admin' },
      ],
    });
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    const tree = await renderNode(
      <GroupInfoSheet
        visible
        conversation={demotedGroup}
        onClose={jest.fn()}
        onLeftOrDeleted={jest.fn()}
      />,
    );
    expect(allText(tree)).not.toContain('Delete Group');
    expect(allText(tree)).not.toContain('Kick');
    expect(allText(tree)).toContain('Leave Group');
  });

  it('FriendsView switches tabs and handles accept, decline, send, message, remove, and block', async () => {
    const api = makeApi();
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    const onOpen = jest.fn();

    const tree = await renderNode(<FriendsView onOpenConversation={onOpen} />);
    expect(allText(tree)).toContain('Alice');

    await pressByLabel(tree, 'Message alice');
    expect(onOpen).toHaveBeenCalledTimes(1);

    await pressByText(tree, 'Pending (1)');
    expect(allText(tree)).toContain('Bob');
    expect(allText(tree)).toContain('carol');
    await pressByLabel(tree, 'Accept bob');
    expect(api.respondFriendRequest).toHaveBeenCalledWith('req-in-1', 'accept');

    await ReactTestRenderer.act(async () => {
      useFriendStore.getState().setIncomingRequests([
        {
          id: 'req-in-2',
          fromUserId: BOB_ID,
          fromUsername: 'bob',
          fromDisplayName: 'Bob',
          createdAt: '2026-12-26T00:00:00.000Z',
        },
      ]);
      await Promise.resolve();
    });
    await pressByLabel(tree, 'Decline bob');
    expect(api.respondFriendRequest).toHaveBeenCalledWith('req-in-2', 'decline');

    await pressByText(tree, 'Add Friend');
    await typeByLabel(tree, 'Friend username', 'bob', true);
    expect(allText(tree)).toContain('@bob');
    const sendSpy = jest.spyOn(friendService, 'sendFriendRequest');
    await pressByLabel(tree, 'Add bob');
    expect(sendSpy).toHaveBeenCalledWith(api, { userId: BOB_ID });

    await typeByLabel(tree, 'Friend username', 'dave');
    await pressByText(tree, 'Send Request');
    expect(sendSpy).toHaveBeenCalledWith(api, { username: 'dave' });

    const alertSpy = jest
      .spyOn(Alert, 'alert')
      .mockImplementation((_t, _m, buttons) => {
        const destructive = (buttons as Array<{ style?: string; onPress?: () => void }> | undefined)?.find(
          b => b.style === 'destructive',
        );
        destructive?.onPress?.();
      });

    try {
      await pressByText(tree, 'All');
      await pressByLabel(tree, 'More options for alice');
      await pressByLabel(tree, 'Remove alice');
      expect(api.removeFriend).toHaveBeenCalledWith(ALICE_ID);

      await ReactTestRenderer.act(async () => {
        useFriendStore.getState().setFriends([
          {
            userId: ALICE_ID,
            username: 'alice',
            displayName: 'Alice',
            status: 'online',
          },
        ]);
        await Promise.resolve();
      });
      await pressByLabel(tree, 'More options for alice');
      await pressByLabel(tree, 'Block alice');
      expect(api.blockUser).toHaveBeenCalledWith(ALICE_ID);
    } finally {
      alertSpy.mockRestore();
    }
  });

  async function renderPagedMessages() {
    const api = makeApi();
    let page = 0;
    const fetchImpl = jest.fn(async (url: string) => {
      if (url.endsWith('/server/capabilities')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ features: { collectionPagesV1: true } }),
        };
      }
      page = url.endsWith('page=v1') ? 1 : page + 1;
      const row = page;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          conversations: [{ id: String(row), name: 'Loaded ' + row }],
          next_cursor: row < 5 ? 'p' + (row + 1) : null,
        }),
      };
    });
    const reader = new ConcordApi(
      api.apiOrigin,
      SELF_ID,
      fetchImpl as unknown as Fetch,
    );
    api.listDmConversationSnapshot =
      reader.listDmConversationSnapshot.bind(reader);
    Object.defineProperty(api, 'collectionGeneration', {
      get: () => reader.collectionGeneration,
    });
    api.setDmPagePrompt = reader.setDmPagePrompt.bind(reader);
    useDMStore.getState().setConversations([makeGroup()]);
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    const tree = await renderNode(<MessagesTab onOpenConversation={jest.fn()} />);
    return { api, tree, reader, fetchImpl, page: () => page };
  }

  it('discards a superseded prompt without showing a retry after reconnect', async () => {
    const { api, reader, tree } = await renderPagedMessages();
    expect(allText(tree)).toContain('Continue loading');
    await ReactTestRenderer.act(async () => {
      reader.invalidateCollectionCapabilities();
      api.listDmConversationSnapshot = jest.fn().mockResolvedValue({
        conversations: [makeConv()],
        serverOrdered: true,
      });
      await dmService.hydrateConversations(api);
    });
    expect(allText(tree)).toContain('Alice');
    expect(allText(tree)).not.toContain('Continue loading');
    expect(allText(tree)).not.toContain('Retry loading');
  });

  it('keeps complete conversations visible through pause, cancel and retry, then continues from the staged cursor', async () => {
    const { tree, fetchImpl, page } = await renderPagedMessages();
    expect(allText(tree)).toContain('Core Team');
    expect(allText(tree)).not.toContain('Loaded 1');
    expect(page()).toBe(4);
    await pressByText(tree, 'Cancel');
    expect(allText(tree)).toContain('Core Team');
    expect(allText(tree)).toContain('Conversation refresh cancelled.');
    expect(page()).toBe(4);
    await pressByText(tree, 'Retry loading');
    expect(allText(tree)).toContain('Continue loading');
    expect(allText(tree)).toContain('Core Team');
    await pressByText(tree, 'Continue loading');
    expect(page()).toBe(5);
    expect(fetchImpl.mock.calls.at(-1)?.[0]).toContain('cursor=p5');
    expect(allText(tree)).not.toContain('Core Team');
    expect(allText(tree)).not.toContain('Continue loading');
    expect(useDMStore.getState().conversations.map(row => row.id)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
  });

  it('keeps deferred conversations in server order and opens them without preloading history', async () => {
    const deferred = makeGroup({
      lastMessageDeferred: true,
      createdAt: '2024-01-01T00:00:00Z',
    });
    const api = makeApi();
    api.listDmConversationSnapshot = jest.fn().mockResolvedValue({
      conversations: [deferred, makeConv()],
      serverOrdered: true,
    });
    const preview = jest.spyOn(dmPreviewCache, 'request');
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    const onOpen = jest.fn();

    const tree = await renderNode(<MessagesTab onOpenConversation={onOpen} />);
    const rows: DMConversation[] = tree.root.findByType(FlatList).props.data;
    expect(rows.map(row => row.id)).toEqual([GROUP_ID, CONV_ID]);
    expect(allText(tree)).toContain('Open to view latest message');
    expect(allText(tree)).toContain('No messages yet');
    expect(preview).not.toHaveBeenCalled();
    await pressByText(tree, 'Core Team');
    expect(onOpen).toHaveBeenCalledWith(deferred);
  });

  async function renderReactionChat(legacy = false) {
    const api = makeApi();
    api.getMessageReactionUsers = jest.fn().mockResolvedValue({
      users: [{ user_id: ALICE_ID, username: 'alice', display_name: 'Alice' }],
      nextCursor: null,
    });
    useSession.setState({
      stage: { kind: 'signed_in', userId: SELF_ID },
      identity: 'fixture' as KeyHandle,
      api,
    });
    const lines: ChatLine[] = [
      {
        id: 'message-1',
        userId: SELF_ID,
        sender: 'Me',
        text: 'A message',
        reactions: [
          { emoji: '👍', count: 2, me: true },
          {
            emoji: 'custom:123',
            custom_emoji: { name: 'wave' },
            count: 1,
            me: false,
          },
        ],
      },
    ];
    if (legacy) delete lines[0].reactions;
    const conversation = {
      lines,
      dropped: false,
      onChange: null as (() => void) | null,
      start: jest.fn().mockResolvedValue(undefined),
      send: jest.fn(),
      close: jest.fn(),
      openAttachment: jest.fn(),
      toggleReaction: jest.fn().mockResolvedValue(undefined),
    };
    const tree = await renderNode(
      <SafeAreaProvider>
        <Chat
          dm={{ id: CONV_ID, title: 'Chat', unreadCount: 0, lastActivity: '' }}
          onBack={jest.fn()}
          open={() => conversation}
        />
      </SafeAreaProvider>,
    );
    return { tree, api, conversation };
  }

  it('hides controls and never fetches people or toggles for legacy lines', async () => {
    const { tree, api, conversation } = await renderReactionChat(true);
    expect(allText(tree)).toContain('A message');
    expect(allText(tree)).not.toContain('View reactions');
    expect(allText(tree)).not.toContain(':wave:');
    expect(api.getMessageReactionUsers).not.toHaveBeenCalled();
    expect(conversation.toggleReaction).not.toHaveBeenCalled();
  });

  it('keeps chip toggles separate from opening and selecting in the reaction sheet', async () => {
    const { tree, api, conversation } = await renderReactionChat();
    expect(allText(tree)).toContain(':wave: 1');
    expect(allText(tree)).not.toContain('Alice');
    await pressByLabel(tree, '👍, 2 reactions, you reacted');
    expect(conversation.toggleReaction).toHaveBeenCalledWith('message-1', '👍');
    await pressByLabel(tree, 'View reactions');
    expect(allText(tree)).toContain('Select an emoji to see who reacted');
    expect(api.getMessageReactionUsers).not.toHaveBeenCalled();
    await pressByLabel(tree, ':wave:, 1 reactions');
    expect(api.getMessageReactionUsers).toHaveBeenCalledWith(
      'message-1',
      'custom:123',
      undefined,
      expect.objectContaining({ aborted: false }),
    );
    expect(allText(tree)).toContain('Alice');
    expect(conversation.toggleReaction).toHaveBeenCalledTimes(1);
    await pressByLabel(tree, 'Close reactions');
    expect(allText(tree)).not.toContain('Alice');
  });

  it('keeps the sheet and trigger when only older symbols remain', async () => {
    const { tree, api, conversation } = await renderReactionChat();
    api.getMessageReactionPage = jest.fn().mockResolvedValue({
      reactions: [{ emoji: '👀', count: 3, me: false }],
      nextCursor: null,
    });
    await pressByLabel(tree, 'View reactions');
    await ReactTestRenderer.act(async () => {
      conversation.lines = [
        {
          ...conversation.lines[0],
          reactions: [],
          reactionsNextCursor: 'older',
        },
      ];
      conversation.onChange?.();
    });
    expect(tree.root.findAllByType(Modal)).toHaveLength(1);
    await pressByLabel(tree, 'More emoji');
    expect(allText(tree)).toContain('👀 3');
    await pressByLabel(tree, 'Close reactions');
    await pressByLabel(tree, 'View reactions');
    expect(allText(tree)).toContain('More emoji');
    expect(api.getMessageReactionUsers).not.toHaveBeenCalled();
    expect(conversation.toggleReaction).not.toHaveBeenCalled();
  });

  it('surfaces a refused toggle once and allows another symbol', async () => {
    const { tree, conversation } = await renderReactionChat();
    conversation.toggleReaction.mockRejectedValueOnce(
      new Error('untrusted detail'),
    );
    await pressByLabel(tree, 'wave, 1 reactions');
    expect(allText(tree)).toContain('Could not reach the server');
    expect(allText(tree)).not.toContain('untrusted detail');
    expect(conversation.toggleReaction).toHaveBeenCalledTimes(1);
    await pressByLabel(tree, '👍, 2 reactions, you reacted');
    expect(allText(tree)).not.toContain('Could not reach the server');
    expect(conversation.toggleReaction).toHaveBeenCalledTimes(2);
  });

  it.each(['locking', 'message deletion', 'last reaction removal'])(
    'dismisses the sheet and cancels a people read on %s',
    async reason => {
      const { tree, api, conversation } = await renderReactionChat();
      const read = jest.mocked(api.getMessageReactionUsers);
      read.mockImplementation(() => new Promise(() => {}));
      await pressByLabel(tree, 'View reactions');
      await pressByLabel(tree, ':wave:, 1 reactions');
      const signal = read.mock.calls[0][3];
      expect(signal?.aborted).toBe(false);
      await ReactTestRenderer.act(async () => {
        if (reason === 'locking') useSecurityStore.setState({ locked: true });
        else {
          conversation.lines =
            reason === 'message deletion'
              ? []
              : [{ ...conversation.lines[0], reactions: [] }];
          conversation.onChange?.();
        }
      });
      expect(signal?.aborted).toBe(true);
      expect(tree.root.findAllByType(Modal)).toHaveLength(0);
      await ReactTestRenderer.act(async () => {
        useSecurityStore.setState({ locked: false });
      });
      expect(tree.root.findAllByType(Modal)).toHaveLength(0);
    },
  );

  it('Chat renders Group info button only when conversation is a group', async () => {
    const onOpenGroupInfo = jest.fn();
    const fakeConv = {
      lines: [],
      dropped: false,
      onChange: null,
      start: jest.fn().mockResolvedValue(undefined),
      send: jest.fn().mockResolvedValue(undefined),
      close: jest.fn(),
      openAttachment: jest.fn(),
    };
    const tree = await renderNode(
      <SafeAreaProvider>
        <Chat
          dm={{
            id: GROUP_ID,
            title: 'Core Team',
            unreadCount: 0,
            lastActivity: '2026-12-26T00:00:00.000Z',
          }}
          conversation={makeGroup()}
          onBack={jest.fn()}
          onOpenGroupInfo={onOpenGroupInfo}
          open={() => fakeConv}
        />
      </SafeAreaProvider>,
    );
    await pressByLabel(tree, 'Group info');
    expect(onOpenGroupInfo).toHaveBeenCalledTimes(1);

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const dmTree = await renderNode(
      <SafeAreaProvider>
        <Chat
          dm={{
            id: CONV_ID,
            title: 'Alice',
            unreadCount: 0,
            lastActivity: '2026-12-26T00:00:00.000Z',
          }}
          conversation={makeConv()}
          onBack={jest.fn()}
          onOpenGroupInfo={onOpenGroupInfo}
          open={() => fakeConv}
        />
      </SafeAreaProvider>,
    );
    expect(
      dmTree.root.findAll(n => n.props.accessibilityLabel === 'Group info'),
    ).toHaveLength(0);
  });

  it('hides native DM and group modals while app lock is active', async () => {
    const api = makeApi();
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    useSecurityStore.setState({ locked: true });

    const groupTree = await renderNode(
      <GroupInfoSheet
        visible
        conversation={makeGroup()}
        onClose={jest.fn()}
        onLeftOrDeleted={jest.fn()}
      />,
    );
    expect(groupTree.root.findByType(Modal).props.visible).toBe(false);

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const dmTree = await renderNode(
      <NewDmModal visible onClose={jest.fn()} onOpened={jest.fn()} />,
    );
    expect(dmTree.root.findByType(Modal).props.visible).toBe(false);

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const createTree = await renderNode(
      <CreateGroupModal visible onClose={jest.fn()} onCreated={jest.fn()} />,
    );
    expect(createTree.root.findByType(Modal).props.visible).toBe(false);
  });

  it('MessagesTab retries preview decryption after dmPreviewCache invalidation', async () => {
    const conv = makeConv({
      lastMessage: {
        content: 'cipher-1',
        userId: ALICE_ID,
        createdAt: '2026-12-26T00:00:00.000Z',
        keyVersion: 1,
      },
    });
    const api = makeApi();
    (api.listDmConversations as jest.Mock).mockResolvedValue([conv]);
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    const reqSpy = jest.spyOn(dmPreviewCache, 'request');

    await renderNode(<MessagesTab onOpenConversation={jest.fn()} />);
    expect(reqSpy).toHaveBeenCalledTimes(1);

    await ReactTestRenderer.act(async () => {
      dmPreviewCache.forget(conv.id);
      await Promise.resolve();
    });
    expect(reqSpy).toHaveBeenCalledTimes(2);
  });

  it('MessagesTab defers preview decryption while locked and retries on unlock', async () => {
    const conv = makeConv({
      lastMessage: {
        content: 'cipher-locked',
        userId: ALICE_ID,
        createdAt: '2026-12-26T00:00:00.000Z',
        keyVersion: 1,
      },
    });
    const api = makeApi();
    (api.listDmConversations as jest.Mock).mockResolvedValue([conv]);
    useSession.setState({ stage: { kind: 'signed_in', userId: SELF_ID }, api });
    useSecurityStore.setState({ locked: true });
    const reqSpy = jest.spyOn(dmPreviewCache, 'request');

    await renderNode(<MessagesTab onOpenConversation={jest.fn()} />);
    expect(reqSpy).not.toHaveBeenCalled();

    await ReactTestRenderer.act(async () => {
      useSecurityStore.setState({ locked: false });
      await Promise.resolve();
    });
    expect(reqSpy).toHaveBeenCalledTimes(1);
  });
});
