import type { ConcordApi } from '../core/ConcordApi';
import type {
  ConnectionState,
  MobileWebSocketClient,
} from '../core/MobileWebSocketClient';
import { e2eeService } from '../e2ee/e2eeService';
import { dmPreviewCache } from '../services/dmPreviewCache';
import * as dmService from '../services/dmService';
import { attachRealtimeBridge } from '../services/realtimeBridge';
import { useChatStore } from '../stores/chatStore';
import { useDMStore } from '../stores/dmStore';
import { useFriendStore } from '../stores/friendStore';
import { usePermissionStore } from '../stores/permissionStore';
import { useUIStore } from '../stores/uiStore';

type Handler = (event: unknown) => void;

function createFakeWs() {
  const handlers = new Map<string, Set<Handler>>();
  const stateListeners = new Set<(state: ConnectionState) => void>();

  const ws = {
    on(type: string, handler: Handler) {
      let set = handlers.get(type);
      if (!set) {
        set = new Set();
        handlers.set(type, set);
      }
      set.add(handler);
      return () => {
        set?.delete(handler);
      };
    },
    onConnectionState(listener: (state: ConnectionState) => void) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
  } as unknown as MobileWebSocketClient;

  return {
    ws,
    emit(type: string, data: unknown) {
      const set = handlers.get(type);
      if (!set) return;
      for (const h of set) {
        h({ type, data });
      }
    },
    emitState(state: ConnectionState) {
      for (const l of stateListeners) {
        l(state);
      }
    },
    listenerCount() {
      let total = stateListeners.size;
      for (const set of handlers.values()) {
        total += set.size;
      }
      return total;
    },
  };
}

function mockApi() {
  return {
    userId: 'self',
    authGeneration: 1,
    apiOrigin: 'https://chat.concord.test',
    getDmConversation: jest.fn().mockResolvedValue({
      id: 'conv-1',
      isGroup: true,
      isPersonal: false,
      name: 'Group',
      participants: [
        { userId: 'self', username: 'me', role: 'admin' },
        { userId: 'u-2', username: 'bob', role: 'member' },
      ],
      lastMessage: null,
      unreadCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    }),
    listDmConversations: jest.fn().mockResolvedValue([]),
    listFriends: jest.fn().mockResolvedValue([]),
    listFriendRequests: jest.fn().mockResolvedValue({
      incoming: [],
      outgoing: [],
    }),
  } as unknown as ConcordApi;
}

describe('realtimeBridge', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    e2eeService.setRecipientKeyGate(null);
    useDMStore.getState().reset();
    useFriendStore.getState().reset();
    useChatStore.getState().reset();
    usePermissionStore.getState().reset();
    useUIStore.getState().reset();
    dmPreviewCache.clear();
  });

  afterEach(() => {
    e2eeService.setRecipientKeyGate(null);
  });

  it('maps connection state and detaches all listeners cleanly', () => {
    const fake = createFakeWs();
    const detach = attachRealtimeBridge(fake.ws, mockApi());

    fake.emitState('reconnecting');
    expect(useUIStore.getState().connectionState).toBe('reconnecting');
    fake.emitState('connected');
    expect(useUIStore.getState().connectionState).toBe('connected');
    fake.emitState('disconnected');
    expect(useUIStore.getState().connectionState).toBe('offline');

    detach();
    expect(fake.listenerCount()).toBe(0);
  });

  it('handles friend requests, flat+nested accepts, removals, and code claims', () => {
    const fake = createFakeWs();
    attachRealtimeBridge(fake.ws, mockApi());

    fake.emit('friend_request_received', {
      id: 'req-1',
      from_user_id: 'u-1',
      from_username: 'alice',
      created_at: '2026-01-01T00:00:00.000Z',
    });
    expect(useFriendStore.getState().incomingRequests).toHaveLength(1);

    // Flat accept
    fake.emit('friend_request_accepted', {
      id: 'f-1',
      user_id: 'u-2',
      username: 'bob',
    });
    // Nested accept
    fake.emit('friend_request_accepted', {
      request_id: 'out-1',
      friend: {
        id: 'f-2',
        user_id: 'u-3',
        username: 'carol',
        status: 'online',
      },
    });
    expect(useFriendStore.getState().friends).toHaveLength(2);

    // Code claim flat accepted
    fake.emit('friend_code_claimed', {
      friendship_id: 'f-3',
      status: 'accepted',
      user_id: 'u-4',
      username: 'dave',
    });
    // Code claim nested request
    fake.emit('friend_code_claimed', {
      request: {
        id: 'req-2',
        from_user_id: 'u-5',
        from_username: 'eve',
        created_at: '2026-01-01T00:00:00.000Z',
      },
    });
    expect(useFriendStore.getState().friends).toHaveLength(3);
    expect(useFriendStore.getState().incomingRequests).toHaveLength(2);

    fake.emit('friend_removed', { user_id: 'u-2' });
    expect(useFriendStore.getState().friends).toHaveLength(2);
  });

  it('handles presence snapshot, presence updates (skipping self), and profile_updated', () => {
    useFriendStore.getState().setFriends([
      { userId: 'u-1', username: 'alice', status: 'offline' },
    ]);
    useDMStore.getState().setConversations([
      {
        id: 'conv-1',
        isGroup: false,
        isPersonal: false,
        name: null,
        participants: [{ userId: 'u-1', username: 'alice' }],
        lastMessage: null,
        unreadCount: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    const fake = createFakeWs();
    attachRealtimeBridge(fake.ws, mockApi());

    fake.emit('presence_snapshot', {
      users: [{ user_id: 'u-1', status: 'dnd' }],
    });
    expect(useFriendStore.getState().friends[0].status).toBe('dnd');

    fake.emit('presence', { user_id: 'u-1', status: 'online' });
    expect(useFriendStore.getState().friends[0].status).toBe('online');

    fake.emit('presence', { user_id: 'self', status: 'offline' });
    fake.emit('profile_updated', {
      user_id: 'u-1',
      username: 'alice_new',
      display_name: 'Alice',
    });
    expect(useFriendStore.getState().friends[0].username).toBe('alice_new');
    expect(useDMStore.getState().conversations[0].participants[0].username).toBe(
      'alice_new',
    );
  });

  it('handles DM lifecycle, participant refetch on missing username, and unread notify keyVersion preservation', async () => {
    const api = mockApi();
    const fake = createFakeWs();
    attachRealtimeBridge(fake.ws, api);
    const revokeSpy = jest
      .spyOn(e2eeService, 'revokeChannelAccess')
      .mockImplementation(() => {});
    const invSpy = jest
      .spyOn(e2eeService, 'invalidateChannelKey')
      .mockImplementation(() => {});

    fake.emit('dm_conversation_created', {
      conversation: {
        id: 'conv-1',
        is_group: true,
        name: 'Team',
        participants: [{ user_id: 'self', username: 'me', role: 'admin' }],
        created_at: '2026-01-01T00:00:00.000Z',
      },
    });
    expect(useDMStore.getState().conversations).toHaveLength(1);

    // Missing username triggers REST refetch.
    fake.emit('dm_participant_added', {
      conversation_id: 'conv-1',
      user_id: 'u-2',
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(api.getDmConversation).toHaveBeenCalledWith('conv-1');

    // Message sets keyVersion = 3, unlabelled notify with same ciphertext preserves it.
    fake.emit('dm_message', {
      conversation_id: 'conv-1',
      user_id: 'u-2',
      content: 'cipher-xyz',
      key_version: 3,
      created_at: '2026-01-02T00:00:00.000Z',
    });
    expect(useDMStore.getState().conversations[0].lastMessage?.keyVersion).toBe(3);
    expect(useDMStore.getState().conversations[0].unreadCount).toBe(1);

    fake.emit('dm_unread_notify', {
      conversation_id: 'conv-1',
      last_message: {
        content: 'cipher-xyz',
        user_id: 'u-2',
        created_at: '2026-01-02T00:00:00.000Z',
      },
    });
    expect(useDMStore.getState().conversations[0].lastMessage?.keyVersion).toBe(3);
    expect(useDMStore.getState().conversations[0].unreadCount).toBe(2);

    fake.emit('dm_role_changed', {
      conversation_id: 'conv-1',
      user_id: 'u-2',
      role: 'admin',
    });
    expect(
      useDMStore
        .getState()
        .conversations[0].participants.find(p => p.userId === 'u-2')?.role,
    ).toBe('admin');

    // Non-terminal hide
    fake.emit('dm_conversation_hidden', {
      conversation_id: 'conv-1',
      hidden_at: '2026-01-03T00:00:00.000Z',
    });
    expect(invSpy).toHaveBeenCalledWith('conv-1');
    expect(useDMStore.getState().conversations).toHaveLength(0);

    // Terminal delete
    fake.emit('dm_group_deleted', { conversation_id: 'conv-1' });
    expect(revokeSpy).toHaveBeenCalledWith('conv-1');
  });

  it('handles key_needed, key_revocation, key_delivered, and epoch_revoked error', () => {
    useDMStore.getState().setConversations([
      {
        id: 'conv-1',
        isGroup: true,
        isPersonal: false,
        name: 'Team',
        participants: [
          { userId: 'self', username: 'me' },
          { userId: 'u-2', username: 'bob' },
        ],
        lastMessage: null,
        unreadCount: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const fake = createFakeWs();
    const api = mockApi();
    attachRealtimeBridge(fake.ws, api);

    const pendingSpy = jest
      .spyOn(e2eeService, 'processPendingKeyRequests')
      .mockResolvedValue();
    const invSpy = jest
      .spyOn(e2eeService, 'invalidateChannelKey')
      .mockImplementation(() => {});
    const rotSpy = jest
      .spyOn(dmService, 'handleKeyRevocationRotation')
      .mockResolvedValue();

    // Fail closed when no RecipientKeyGate is configured.
    fake.emit('key_needed', { user_id: 'u-2', channel_ids: ['conv-1'] });
    expect(pendingSpy).not.toHaveBeenCalled();

    e2eeService.setRecipientKeyGate(async (_userId, key) => key);
    fake.emit('key_needed', { user_id: 'u-2', channel_ids: ['conv-1'] });
    expect(pendingSpy).toHaveBeenCalledTimes(1);

    fake.emit('key_revocation', {
      channel_id: 'conv-1',
      revoked_epoch: 1,
      new_epoch: 2,
    });
    expect(invSpy).toHaveBeenCalledWith('conv-1');
    expect(rotSpy).toHaveBeenCalledWith(api, 'conv-1', 1, 2);

    fake.emit('key_delivered', { channel_id: 'conv-1', user_id: 'self' });
    fake.emit('error', { code: 'epoch_revoked', conversation_id: 'conv-1' });
    expect(invSpy).toHaveBeenCalledTimes(3);
  });

  it('handles online_user_ids snapshot, direct participant add/remove, clear, purge, and unhide', () => {
    useFriendStore.getState().setFriends([
      { userId: 'u-1', username: 'alice', status: 'offline' },
      { userId: 'u-2', username: 'bob', status: 'online' },
    ]);
    useDMStore.getState().setConversations([
      {
        id: 'conv-1',
        isGroup: true,
        isPersonal: false,
        name: 'Team',
        participants: [{ userId: 'self', username: 'me', role: 'admin' }],
        lastMessage: null,
        unreadCount: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    useChatStore.getState().setMessages('conv-1', [
      {
        id: 'm-1',
        channel_id: 'conv-1',
        user_id: 'self',
        username: 'me',
        content: 'hi',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const api = mockApi();
    const fake = createFakeWs();
    attachRealtimeBridge(fake.ws, api);
    const revokeSpy = jest
      .spyOn(e2eeService, 'revokeChannelAccess')
      .mockImplementation(() => {});

    fake.emit('presence_snapshot', { online_user_ids: ['u-1'] });
    expect(useFriendStore.getState().friends[0].status).toBe('online');
    expect(useFriendStore.getState().friends[1].status).toBe('offline');

    fake.emit('dm_participant_added', {
      conversation_id: 'conv-1',
      user_id: 'u-2',
      username: 'bob',
    });
    expect(useDMStore.getState().conversations[0].participants).toHaveLength(2);

    fake.emit('dm_participant_removed', {
      conversation_id: 'conv-1',
      user_id: 'u-2',
    });
    expect(useDMStore.getState().conversations[0].participants).toHaveLength(1);

    fake.emit('dm_conversation_cleared', {
      conversation_id: 'conv-1',
      cleared_at: '2026-01-02T00:00:00.000Z',
    });
    expect(useChatStore.getState().messagesByScope.get('conv-1') ?? []).toHaveLength(0);

    fake.emit('dm_purged', {
      conversation_id: 'conv-1',
      purged_by: 'self',
      deleted_count: 1,
      range: 'all',
    });

    useDMStore.getState().clearUnread('conv-1');
    expect(useDMStore.getState().conversations[0].unreadCount).toBe(0);

    fake.emit('dm_conversation_hidden', {
      conversation_id: 'conv-1',
      hidden_at: null,
    });
    expect(api.listDmConversations).toHaveBeenCalledTimes(1);

    // Self removal is terminal
    fake.emit('dm_participant_removed', {
      conversation_id: 'conv-1',
      user_id: 'self',
    });
    expect(revokeSpy).toHaveBeenCalledWith('conv-1');
    expect(useDMStore.getState().conversations).toHaveLength(0);
  });

  it.each([
    ['dm_conversation_cleared', { cleared_at: '2026-01-02T00:00:00.000Z' }],
    ['dm_purged', { range: 'all', deleted_count: 1, purged_by: 'self' }],
  ] as const)('removes a deferred preview after %s', async (type, data) => {
    const api = mockApi();
    const current = await api.getDmConversation('conv-1');
    const fake = createFakeWs();
    const detach = attachRealtimeBridge(fake.ws, api);
    useDMStore
      .getState()
      .setConversations([{ ...current, lastMessageDeferred: true }], {
        preserveServerOrder: true,
      });

    fake.emit(type, { ...data, conversation_id: current.id });

    expect(useDMStore.getState().conversations[0]).toMatchObject({
      lastMessage: null,
      lastMessageDeferred: false,
    });
    detach();
  });

  it.each([
    ['dm_message_update', true],
    ['dm_message_delete', true],
    ['dm_message_update', false],
  ] as const)('refreshes %s with server ordering %s', async (type, ordered) => {
    const api = mockApi();
    const current = await api.getDmConversation('conv-1');
    jest.mocked(api.getDmConversation).mockClear();
    const first = {
      ...current,
      id: 'deferred-first',
      createdAt: '2020-01-01T00:00:00.000Z',
      lastMessageDeferred: true,
    };
    const stale = {
      ...current,
      name: 'Before refresh',
      createdAt: '2019-01-01T00:00:00.000Z',
    };
    useDMStore
      .getState()
      .setConversations([first, stale], { preserveServerOrder: ordered });
    const fake = createFakeWs();
    const detach = attachRealtimeBridge(fake.ws, api);
    const before = useDMStore.getState().mutationVersion;

    fake.emit(type, { conversation_id: current.id, id: 'm-1' });
    await new Promise<void>(resolve => setImmediate(resolve));

    expect(api.getDmConversation).toHaveBeenCalledWith(current.id);
    expect(useDMStore.getState().conversations).toEqual(
      ordered ? [first, current] : [current, first],
    );
    expect(useDMStore.getState().mutationVersion).toBe(before + 1);
    detach();
  });

  it('retains presence snapshot arriving before friends hydrate and preserves newer messages on expiry purge', async () => {
    const api = mockApi();
    const fake = createFakeWs();
    attachRealtimeBridge(fake.ws, api);

    // Snapshot arrives BEFORE hydrateFriends/setFriends
    fake.emit('presence_snapshot', {
      users: [{ user_id: 'u-9', status: 'dnd' }],
    });
    useFriendStore.getState().setFriends([
      { userId: 'u-9', username: 'zoe', status: 'offline' },
    ]);
    expect(useFriendStore.getState().friends[0].status).toBe('dnd');

    // Accepted flat friend event also preserves retained live presence
    fake.emit('friend_request_accepted', {
      id: 'f-9',
      user_id: 'u-9',
      username: 'zoe',
    });
    expect(
      useFriendStore.getState().friends.find(f => f.userId === 'u-9')?.status,
    ).toBe('dnd');

    // Expiry purge keeps messages newer than expires_before
    useChatStore.getState().setMessages('conv-1', [
      {
        id: 'old-m',
        channel_id: 'conv-1',
        user_id: 'self',
        username: 'me',
        content: 'old',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'new-m',
        channel_id: 'conv-1',
        user_id: 'self',
        username: 'me',
        content: 'new',
        created_at: '2026-02-01T00:00:00.000Z',
        updated_at: '2026-02-01T00:00:00.000Z',
      },
    ]);
    fake.emit('dm_purged', {
      conversation_id: 'conv-1',
      reason: 'expiry',
      purged_by: null,
      expires_before: '2026-01-15T00:00:00.000Z',
    });
    const remaining = useChatStore.getState().messagesByScope.get('conv-1') ?? [];
    expect(remaining.map(m => m.id)).toEqual(['new-m']);

    // Bounded manual purge clears cached history and refreshes conversation metadata
    fake.emit('dm_purged', {
      conversation_id: 'conv-1',
      purged_by: 'self',
      deleted_count: 1,
      range: '1h',
    });
    expect(useChatStore.getState().messagesByScope.get('conv-1') ?? []).toHaveLength(0);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(api.getDmConversation).toHaveBeenCalledWith('conv-1');
  });

  it('rechecks capabilities once before reconnect reads, but not on initial connection', async () => {
    const api = mockApi();
    const invalidate = jest.fn();
    api.invalidateCollectionCapabilities = invalidate;
    const fake = createFakeWs();
    const detach = attachRealtimeBridge(fake.ws, api);
    fake.emit('connection_ready', { client_id: 'c1', user_id: 'self' });
    expect(invalidate).not.toHaveBeenCalled();
    fake.emitState('disconnected');
    fake.emit('connection_ready', { client_id: 'c2', user_id: 'self' });
    fake.emit('connection_ready', { client_id: 'c2', user_id: 'self' });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(api.listDmConversations).mock.invocationCallOrder[0],
    );
    await new Promise<void>(resolve => setImmediate(resolve));
    detach();
  });

  it('coalesces negotiated live activity and recovers after a failed refresh', async () => {
    const api = mockApi();
    const current = await api.getDmConversation('conv-1');
    const snapshot = jest
      .fn()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue({
        conversations: [{ ...current, unreadCount: 4 }],
        serverOrdered: true,
      });
    api.listDmConversationSnapshot = snapshot;
    const fake = createFakeWs();
    const detach = attachRealtimeBridge(fake.ws, api);
    useDMStore
      .getState()
      .setConversations(
        [{ ...current, lastMessageDeferred: true, lastActivity: current.createdAt }],
        { preserveServerOrder: true },
      );
    fake.emit('dm_message', {
      conversation_id: 'conv-1',
      user_id: 'u-2',
      content: 'fixture',
      created_at: '2026-01-02T00:00:00.000Z',
    });
    fake.emit('dm_unread_notify', { conversation_id: 'conv-1' });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(useDMStore.getState().conversations[0]).toMatchObject({
      lastMessageDeferred: false,
      lastActivity: '2026-01-02T00:00:00.000Z',
      unreadCount: 2,
    });
    fake.emit('dm_conversation_created', {
      conversation: {
        id: 'conv-2',
        is_group: true,
        participants: [],
        created_at: '2026-01-03T00:00:00.000Z',
      },
    });
    expect(useDMStore.getState().conversations.map(c => c.id)).toEqual([
      'conv-2',
      'conv-1',
    ]);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(useDMStore.getState().conversations.map(c => c.id)).toEqual([
      'conv-1',
    ]);
    expect(useDMStore.getState().conversations[0].unreadCount).toBe(4);
    detach();
  });

  it('reconciles conversations and friends on connection_ready after disconnect', () => {
    const api = mockApi();
    const fake = createFakeWs();
    attachRealtimeBridge(fake.ws, api);

    fake.emitState('reconnecting');
    expect(api.listDmConversations).not.toHaveBeenCalled();
    expect(api.listFriends).not.toHaveBeenCalled();

    fake.emit('connection_ready', { client_id: 'c1', user_id: 'self' });
    expect(api.listDmConversations).toHaveBeenCalledTimes(1);
    expect(api.listFriends).toHaveBeenCalledTimes(1);
  });

  it('fails closed and refreshes permissions on RBAC, SBAC, and ownership events', async () => {
    const api = mockApi();
    const getServerPermissions = jest.fn().mockResolvedValue(8n);
    const getChannelPermissions = jest.fn().mockResolvedValue(1n);
    api.getServerPermissions = getServerPermissions;
    api.getChannelPermissions = getChannelPermissions;

    const fake = createFakeWs();
    const detach = attachRealtimeBridge(fake.ws, api);

    const flush = () => new Promise<void>(resolve => setImmediate(resolve));
    const seed = () => {
      getServerPermissions.mockClear();
      getChannelPermissions.mockClear();
      const store = usePermissionStore.getState();
      store.setServerPermissions('s-1', '1');
      store.setChannelPermissions('ch-1', '1', 's-1');
      store.setChannelPermissions('ch-2', '1', 's-1');
      store.setServerPermissions('s-2', '8');
      store.setChannelPermissions('ch-other', '1', 's-2');
    };

    // role_updated fails closed immediately and refreshes server + mapped channels.
    seed();
    fake.emit('role_updated', { server_id: 's-1', role_id: 'r-1' });
    expect(usePermissionStore.getState().serverPermissions.has('s-1')).toBe(false);
    expect(usePermissionStore.getState().channelPermissions.get('ch-1')).toBe(0n);
    expect(usePermissionStore.getState().serverPermissions.has('s-2')).toBe(true);
    expect(usePermissionStore.getState().channelPermissions.get('ch-other')).toBe(1n);
    expect(getServerPermissions).toHaveBeenCalledWith('s-1');
    expect(getChannelPermissions).toHaveBeenCalledWith('ch-1');
    expect(getChannelPermissions).toHaveBeenCalledWith('ch-2');
    await flush();
    expect(usePermissionStore.getState().serverPermissions.get('s-1')).toBe(8n);
    expect(usePermissionStore.getState().channelPermissions.get('ch-1')).toBe(1n);

    // role_deleted refreshes target server.
    seed();
    fake.emit('role_deleted', { server_id: 's-1', role_id: 'r-1' });
    expect(usePermissionStore.getState().serverPermissions.has('s-1')).toBe(false);
    expect(getServerPermissions).toHaveBeenCalledWith('s-1');
    await flush();

    // role_assigned ignores other users and refreshes for self.
    seed();
    fake.emit('role_assigned', { server_id: 's-1', user_id: 'u-other', role_id: 'r-1' });
    expect(usePermissionStore.getState().serverPermissions.has('s-1')).toBe(true);
    expect(getServerPermissions).not.toHaveBeenCalled();
    fake.emit('role_assigned', { server_id: 's-1', user_id: 'self', role_id: 'r-1' });
    expect(usePermissionStore.getState().serverPermissions.has('s-1')).toBe(false);
    expect(getServerPermissions).toHaveBeenCalledWith('s-1');
    await flush();

    // role_unassigned ignores other users and refreshes for self.
    seed();
    fake.emit('role_unassigned', { server_id: 's-1', user_id: 'u-other', role_id: 'r-1' });
    expect(usePermissionStore.getState().serverPermissions.has('s-1')).toBe(true);
    expect(getServerPermissions).not.toHaveBeenCalled();
    fake.emit('role_unassigned', { server_id: 's-1', user_id: 'self', role_id: 'r-1' });
    expect(usePermissionStore.getState().serverPermissions.has('s-1')).toBe(false);
    expect(getServerPermissions).toHaveBeenCalledWith('s-1');
    await flush();

    // channel_permissions_updated fails closed (0n) instead of falling back to server bits, then refreshes.
    seed();
    fake.emit('channel_permissions_updated', { server_id: 's-1', channel_ids: ['ch-1'] });
    expect(usePermissionStore.getState().serverPermissions.get('s-1')).toBe(1n);
    expect(usePermissionStore.getState().channelPermissions.get('ch-1')).toBe(0n);
    expect(usePermissionStore.getState().hasChannelPermission('s-1', 'ch-1', 1n)).toBe(false);
    expect(usePermissionStore.getState().channelPermissions.get('ch-2')).toBe(1n);
    expect(getChannelPermissions).toHaveBeenCalledWith('ch-1');
    await flush();
    expect(usePermissionStore.getState().channelPermissions.get('ch-1')).toBe(1n);

    // ownership_transferred refreshes target server.
    seed();
    fake.emit('ownership_transferred', {
      server_id: 's-1',
      old_owner_id: 'u-1',
      new_owner_id: 'self',
    });
    expect(usePermissionStore.getState().serverPermissions.has('s-1')).toBe(false);
    expect(getServerPermissions).toHaveBeenCalledWith('s-1');
    await flush();

    // ownership_transfer_reversed refreshes target server.
    seed();
    fake.emit('ownership_transfer_reversed', { server_id: 's-1', owner_id: 'u-1' });
    expect(usePermissionStore.getState().serverPermissions.has('s-1')).toBe(false);
    expect(getServerPermissions).toHaveBeenCalledWith('s-1');
    await flush();

    // Sequence guard drops superseded responses.
    let resolveOld!: (v: bigint) => void;
    let resolveNew!: (v: bigint) => void;
    getChannelPermissions
      .mockReturnValueOnce(new Promise<bigint>(r => { resolveOld = r; }))
      .mockReturnValueOnce(new Promise<bigint>(r => { resolveNew = r; }));
    fake.emit('channel_permissions_updated', { server_id: 's-1', channel_ids: ['ch-1'] });
    fake.emit('channel_permissions_updated', { server_id: 's-1', channel_ids: ['ch-1'] });
    resolveNew(4n);
    await flush();
    resolveOld(2n);
    await flush();
    expect(usePermissionStore.getState().channelPermissions.get('ch-1')).toBe(4n);

    // Failed channel refresh drops fail-closed 0n so UI lazy-refetch can recover.
    let rejectFail!: (err: Error) => void;
    getChannelPermissions.mockReturnValueOnce(
      new Promise<bigint>((_r, reject) => { rejectFail = reject; }),
    );
    fake.emit('channel_permissions_updated', { server_id: 's-1', channel_ids: ['ch-1'] });
    expect(usePermissionStore.getState().channelPermissions.get('ch-1')).toBe(0n);
    rejectFail(new Error('network blip'));
    await flush();
    expect(usePermissionStore.getState().channelPermissions.has('ch-1')).toBe(false);

    // Superseded rejection does not clear a newer resolved entry.
    let rejectStale!: (err: Error) => void;
    let resolveFresh!: (v: bigint) => void;
    getChannelPermissions
      .mockReturnValueOnce(new Promise<bigint>((_r, reject) => { rejectStale = reject; }))
      .mockReturnValueOnce(new Promise<bigint>(r => { resolveFresh = r; }));
    fake.emit('channel_permissions_updated', { server_id: 's-1', channel_ids: ['ch-1'] });
    fake.emit('channel_permissions_updated', { server_id: 's-1', channel_ids: ['ch-1'] });
    resolveFresh(4n);
    await flush();
    rejectStale(new Error('late failure'));
    await flush();
    expect(usePermissionStore.getState().channelPermissions.get('ch-1')).toBe(4n);

    // Lifecycle guard drops responses after detach.
    let resolveAfterDetach!: (v: bigint) => void;
    getChannelPermissions.mockReturnValueOnce(
      new Promise<bigint>(r => { resolveAfterDetach = r; }),
    );
    fake.emit('channel_permissions_updated', { server_id: 's-1', channel_ids: ['ch-1'] });
    detach();
    resolveAfterDetach(8n);
    await flush();
    expect(usePermissionStore.getState().channelPermissions.get('ch-1')).toBe(0n);
  });
});
