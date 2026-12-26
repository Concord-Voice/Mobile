import type { ConcordApi } from '../core/ConcordApi';
import { z } from '../protocol/initZod';
import { createSessionStore } from '../state/session';
import { useChannelStore } from '../stores/channelStore';
import { useChatStore } from '../stores/chatStore';
import { useDMStore, type DMConversation } from '../stores/dmStore';
import { useDraftMessageStore } from '../stores/draftMessageStore';
import { useFriendStore } from '../stores/friendStore';
import { useMemberStore } from '../stores/memberStore';
import { usePermissionStore } from '../stores/permissionStore';
import { resetAllStores } from '../stores/resetAll';
import { useSavedGifsStore } from '../stores/savedGifsStore';
import { useServerStore } from '../stores/serverStore';
import {
  createMemoryStorage,
  createValidatedStorage,
} from '../stores/storage';
import { useUnreadStore } from '../stores/unreadStore';
import type { MessageWithStatus } from '../types/chat';
import type { ServerWithRole } from '../types/server';
import { DOS_PROTECTION_LIMIT } from '../utils/messageCharLimit';
import {
  ADMINISTRATOR,
  MANAGE_CHANNELS,
  SEND_MESSAGES,
} from '../utils/permissions';

jest.mock('../ConcordCrypto', () => {
  const unlockIdentity = jest.fn(async () => 'HANDLE');
  const persistIdentity = jest.fn(async () => {});
  const loadIdentity = jest.fn(async () => 'SAVED_HANDLE');
  return {
    unlockIdentity,
    unlockIdentityWithPreferences: jest.fn(
      async (pw: string, s: string, w: string, a: string) => ({
        privateKeyHandle: await (unlockIdentity as jest.Mock)(pw, s, w, a),
        preferencesKeyHandle: 'PREFS_HANDLE',
        publicKeySpkiBase64: 'AAAA',
      }),
    ),
    releaseAll: jest.fn(async () => {}),
    releaseKey: jest.fn(async () => {}),
    persistIdentity,
    persistIdentityWithPreferences: jest.fn(
      async (pk: string, _prefs: string | null, acct: string) =>
        (persistIdentity as jest.Mock)(pk, acct),
    ),
    loadIdentity,
    loadIdentityWithPreferences: jest.fn(async (acct: string, reason: string) => ({
      privateKeyHandle: await (loadIdentity as jest.Mock)(acct, reason),
      preferencesKeyHandle: 'PREFS_HANDLE',
      publicKeySpkiBase64: 'AAAA',
    })),
    deleteIdentity: jest.fn(async () => {}),
    saveSession: jest.fn(async () => {}),
    loadSession: jest.fn(async () => null),
    deleteSession: jest.fn(async () => {}),
    deleteAllSessionBindingKeys: jest.fn(async () => {}),
    randomId: jest.fn(async () => '00000000-0000-4000-8000-000000000001'),
    clearAttachments: jest.fn(async () => {}),
    nativeErrorCode: (e: unknown) =>
      (e as { code?: string } | null)?.code ?? null,
  };
});

const TS1 = '2026-12-25T08:00:00Z';
const TS2 = '2026-12-25T09:00:00Z';
const TS3 = '2026-12-25T10:00:00Z';

function makeMessage(
  id: string,
  channelId: string,
  overrides: Partial<MessageWithStatus> = {},
): MessageWithStatus {
  return {
    id,
    channel_id: channelId,
    user_id: 'user-1',
    username: 'alice',
    content: `msg-${id}`,
    created_at: TS1,
    updated_at: TS1,
    ...overrides,
  };
}

function makeConversation(
  id: string,
  createdAt: string,
  lastMessageAt?: string,
): DMConversation {
  return {
    id,
    isGroup: false,
    isPersonal: false,
    name: null,
    participants: [{ userId: 'user-2', username: 'bob' }],
    lastMessage: lastMessageAt
      ? { content: 'hi', userId: 'user-2', createdAt: lastMessageAt }
      : null,
    unreadCount: 0,
    createdAt,
  };
}

function makeServer(id: string, name: string): ServerWithRole {
  return {
    id,
    name,
    owner_id: 'user-1',
    allow_embedded_content: true,
    created_at: TS1,
    updated_at: TS1,
    role: 'owner',
    member_count: 1,
    online_count: 1,
  };
}

function populateAllStores(): void {
  useChatStore
    .getState()
    .addMessage('ch-1', makeMessage('m-1', 'ch-1', { embeds_suppressed: true }));
  useChatStore.getState().setTyping('ch-1', 'user-2', 'bob', true, 10_000);
  useChatStore.getState().setConnectionStatus(true, 'client-1');

  useDMStore
    .getState()
    .setConversations([makeConversation('dm-1', TS1, TS2)]);
  useDMStore.getState().setActiveConversation('dm-1');

  useFriendStore.getState().setFriends([
    { userId: 'user-2', username: 'bob', status: 'online' },
  ]);
  useFriendStore.getState().addIncomingRequest({
    id: 'req-1',
    fromUserId: 'user-3',
    fromUsername: 'carol',
    createdAt: TS1,
  });
  useFriendStore.getState().blockUser('user-9');

  useServerStore.getState().setServers([makeServer('srv-1', 'Alpha')]);
  useServerStore.getState().setActiveServer('srv-1');
  useServerStore
    .getState()
    .setFolders([{ id: 'fld-1', name: 'Work', serverIds: ['srv-1'] }]);

  useChannelStore.getState().setChannels('srv-1', [
    {
      id: 'ch-1',
      server_id: 'srv-1',
      name: 'general',
      type: 'text',
      position: 0,
      created_at: TS1,
      updated_at: TS1,
    },
  ]);
  useChannelStore.getState().setActiveChannel('srv-1', 'ch-1');

  useMemberStore.getState().setMembers('srv-1', [
    { userId: 'user-1', username: 'alice', status: 'online', roles: [] },
  ]);

  usePermissionStore
    .getState()
    .setServerPermissions('srv-1', String(SEND_MESSAGES));
  usePermissionStore
    .getState()
    .setChannelPermissions('ch-1', String(MANAGE_CHANNELS));

  useUnreadStore.getState().setUnread('ch-1', 3, 1);
  useDraftMessageStore.getState().setDraft('ch-1', 'unsent text');
  useSavedGifsStore.getState().setSlugs(['wave-1']);
}

function expectAllStoresEmpty(): void {
  expect(useChatStore.getState().messagesByScope.size).toBe(0);
  expect(useChatStore.getState().typingByScope.size).toBe(0);
  expect(useChatStore.getState().isConnected).toBe(false);
  expect(useDMStore.getState().conversations).toEqual([]);
  expect(useDMStore.getState().activeConversationId).toBeNull();
  expect(useFriendStore.getState().friends).toEqual([]);
  expect(useFriendStore.getState().incomingRequests).toEqual([]);
  expect(useFriendStore.getState().blockedUserIds.size).toBe(0);
  expect(useServerStore.getState().servers).toEqual([]);
  expect(useServerStore.getState().folders).toEqual([]);
  expect(useServerStore.getState().activeServerId).toBeNull();
  expect(useChannelStore.getState().channelsByServer.size).toBe(0);
  expect(useChannelStore.getState().activeChannelByServer.size).toBe(0);
  expect(useMemberStore.getState().membersByServer.size).toBe(0);
  expect(usePermissionStore.getState().serverPermissions.size).toBe(0);
  expect(usePermissionStore.getState().channelPermissions.size).toBe(0);
  expect(useUnreadStore.getState().byScope.size).toBe(0);
  expect(useDraftMessageStore.getState().drafts).toEqual({});
  expect(useSavedGifsStore.getState().slugs).toEqual([]);
}

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
});

describe('chatStore', () => {
  it('dedupes setMessages, enforces embeds_suppressed ratchet, and handles prepend/add/update/delete', () => {
    const store = useChatStore.getState();
    store.setMessages('ch-1', [
      makeMessage('m-1', 'ch-1', { embeds_suppressed: true }),
      makeMessage('m-1', 'ch-1', { content: 'duplicate' }),
      makeMessage('m-2', 'ch-1', { embeds_suppressed: false }),
    ]);
    expect(useChatStore.getState().messagesByScope.get('ch-1')?.map(m => m.id)).toEqual([
      'm-1',
      'm-2',
    ]);

    // Subsequent REST snapshot or update cannot unset embeds_suppressed.
    useChatStore.getState().setMessages('ch-1', [
      makeMessage('m-1', 'ch-1', { embeds_suppressed: false }),
      makeMessage('m-2', 'ch-1', { embeds_suppressed: false }),
    ]);
    expect(useChatStore.getState().messagesByScope.get('ch-1')?.[0].embeds_suppressed).toBe(
      true,
    );

    useChatStore.getState().prependMessages('ch-1', [
      makeMessage('m-0', 'ch-1'),
      makeMessage('m-1', 'ch-1'),
    ]);
    expect(useChatStore.getState().messagesByScope.get('ch-1')?.map(m => m.id)).toEqual([
      'm-0',
      'm-1',
      'm-2',
    ]);

    useChatStore
      .getState()
      .addMessage('ch-1', makeMessage('m-1', 'ch-1', { embeds_suppressed: false, content: 'edited' }));
    expect(useChatStore.getState().messagesByScope.get('ch-1')?.[1]).toMatchObject({
      content: 'edited',
      embeds_suppressed: true,
    });

    useChatStore
      .getState()
      .updateMessage('ch-1', 'm-1', { embeds_suppressed: false, content: 'v2' });
    expect(useChatStore.getState().messagesByScope.get('ch-1')?.[1]).toMatchObject({
      content: 'v2',
      embeds_suppressed: true,
    });

    useChatStore.getState().deleteMessage('ch-1', 'm-2');
    expect(useChatStore.getState().messagesByScope.get('ch-1')?.map(m => m.id)).toEqual([
      'm-0',
      'm-1',
    ]);
  });

  it('tracks typing indicators and prunes expired entries', () => {
    const now = 1_000_000;
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(now);

    useChatStore.getState().setTyping('ch-1', 'u1', 'alice', true, 5_000);
    useChatStore.getState().setTyping('ch-1', 'u2', 'bob', true, 10_000);
    expect(useChatStore.getState().typingByScope.get('ch-1')?.size).toBe(2);

    useChatStore.getState().pruneExpiredTyping(now + 6_000);
    expect(useChatStore.getState().typingByScope.get('ch-1')?.size).toBe(1);
    expect(useChatStore.getState().typingByScope.get('ch-1')?.has('u2')).toBe(true);

    useChatStore.getState().setTyping('ch-1', 'u2', 'bob', false);
    expect(useChatStore.getState().typingByScope.has('ch-1')).toBe(false);

    dateSpy.mockRestore();
  });
});

describe('dmStore', () => {
  it('sorts conversations by latest activity and clears chatStore on hide/purge', () => {
    useDMStore.getState().setConversations([
      makeConversation('dm-old', TS1),
      makeConversation('dm-mid', TS1, TS2),
      makeConversation('dm-new', TS1, TS3),
    ]);
    expect(useDMStore.getState().conversations.map(c => c.id)).toEqual([
      'dm-new',
      'dm-mid',
      'dm-old',
    ]);

    useChatStore.getState().addMessage('dm-new', makeMessage('m-1', 'dm-new'));
    useChatStore.getState().addMessage('dm-mid', makeMessage('m-2', 'dm-mid'));
    useDMStore.getState().setActiveConversation('dm-new');

    useDMStore.getState().hideConversation('dm-new');
    expect(useChatStore.getState().messagesByScope.has('dm-new')).toBe(false);
    expect(useDMStore.getState().activeConversationId).toBeNull();
    expect(useDMStore.getState().conversations.map(c => c.id)).toEqual([
      'dm-mid',
      'dm-old',
    ]);

    useDMStore.getState().setActiveConversation('dm-mid');
    useDMStore.getState().purgeConversation('dm-mid');
    expect(useChatStore.getState().messagesByScope.has('dm-mid')).toBe(false);
    expect(useDMStore.getState().activeConversationId).toBeNull();
    expect(useDMStore.getState().conversations.map(c => c.id)).toEqual(['dm-old']);
  });
});

describe('friendStore, serverStore, channelStore, memberStore, unreadStore, savedGifsStore', () => {
  it('manages friends, requests, and blocks', () => {
    const f = useFriendStore.getState();
    f.setFriends([{ userId: 'u1', username: 'alice', status: 'offline' }]);
    f.setFriendPresence('u1', 'online');
    expect(useFriendStore.getState().friends[0].status).toBe('online');

    f.addIncomingRequest({
      id: 'r1',
      fromUserId: 'u2',
      fromUsername: 'bob',
      createdAt: TS1,
    });
    expect(useFriendStore.getState().incomingRequests).toHaveLength(1);
    f.removeIncomingRequest('r1');
    expect(useFriendStore.getState().incomingRequests).toHaveLength(0);

    f.blockUser('u1');
    expect(useFriendStore.getState().blockedUserIds.has('u1')).toBe(true);
    expect(useFriendStore.getState().friends).toHaveLength(0);
    f.unblockUser('u1');
    expect(useFriendStore.getState().blockedUserIds.has('u1')).toBe(false);
  });

  it('manages servers, channels sorted by position, and members', () => {
    useServerStore.getState().setServers([makeServer('s1', 'One')]);
    useServerStore.getState().setActiveServer('s1');
    useServerStore.getState().updateServer('s1', { name: 'Renamed' });
    expect(useServerStore.getState().servers[0].name).toBe('Renamed');
    useServerStore.getState().removeServer('s1');
    expect(useServerStore.getState().activeServerId).toBeNull();

    useChannelStore.getState().setChannels('s1', [
      {
        id: 'c2',
        server_id: 's1',
        name: 'second',
        type: 'text',
        position: 2,
        created_at: TS1,
        updated_at: TS1,
      },
      {
        id: 'c1',
        server_id: 's1',
        name: 'first',
        type: 'text',
        position: 1,
        created_at: TS1,
        updated_at: TS1,
      },
    ]);
    expect(
      useChannelStore.getState().channelsByServer.get('s1')?.map(c => c.id),
    ).toEqual(['c1', 'c2']);
    useChannelStore.getState().setActiveChannel('s1', 'c1');
    useChannelStore.getState().removeChannel('s1', 'c1');
    expect(useChannelStore.getState().activeChannelByServer.has('s1')).toBe(false);

    useMemberStore.getState().setMembers('s1', [
      { userId: 'u1', username: 'alice', status: 'offline', roles: [] },
    ]);
    useMemberStore.getState().setMemberPresence('u1', 'dnd');
    expect(
      useMemberStore.getState().membersByServer.get('s1')?.[0].status,
    ).toBe('dnd');
  });

  it('computes unread totals and validates/deduplicates saved GIF slugs', () => {
    useUnreadStore.getState().setUnread('ch-1', 2, 1);
    useUnreadStore.getState().incrementUnread('dm-1', true);
    expect(useUnreadStore.getState().getTotalUnread()).toBe(3);
    expect(useUnreadStore.getState().getTotalMentions()).toBe(2);
    useUnreadStore.getState().markRead('ch-1');
    expect(useUnreadStore.getState().getTotalUnread()).toBe(1);

    useSavedGifsStore
      .getState()
      .setSlugs(['valid-gif', 'valid-gif', 'bad slug!', 'second-gif']);
    expect(useSavedGifsStore.getState().slugs).toEqual([
      'valid-gif',
      'second-gif',
    ]);
    useSavedGifsStore.getState().addSlug('bad slug!');
    useSavedGifsStore.getState().addSlug('second-gif');
    expect(useSavedGifsStore.getState().slugs).toEqual([
      'second-gif',
      'valid-gif',
    ]);
    expect(useSavedGifsStore.getState().hasSlug('second-gif')).toBe(true);
    useSavedGifsStore.getState().removeSlug('second-gif');
    expect(useSavedGifsStore.getState().hasSlug('second-gif')).toBe(false);
  });
});

describe('permissionStore', () => {
  it('fails closed to 0n on missing or invalid bitfields and respects ADMINISTRATOR override', () => {
    const p = usePermissionStore.getState();
    expect(p.hasServerPermission('s1', SEND_MESSAGES)).toBe(false);

    p.setServerPermissions('s1', '-1');
    expect(p.hasServerPermission('s1', SEND_MESSAGES)).toBe(false);

    p.setServerPermissions('s1', String(SEND_MESSAGES));
    expect(p.hasServerPermission('s1', SEND_MESSAGES)).toBe(true);
    expect(p.hasServerPermission('s1', MANAGE_CHANNELS)).toBe(false);

    // Channel override takes precedence for non-admin.
    p.setChannelPermissions('c1', String(MANAGE_CHANNELS));
    expect(p.hasChannelPermission('s1', 'c1', MANAGE_CHANNELS)).toBe(true);
    expect(p.hasChannelPermission('s1', 'c1', SEND_MESSAGES)).toBe(false);
    expect(p.hasChannelPermission('s1', 'c-no-override', SEND_MESSAGES)).toBe(true);

    // Server ADMINISTRATOR overrides channel bitfields.
    p.setServerPermissions('s1', ADMINISTRATOR);
    expect(p.hasChannelPermission('s1', 'c1', SEND_MESSAGES)).toBe(true);
  });
});

describe('createValidatedStorage & draftMessageStore', () => {
  it('rejects corrupt JSON and schema-invalid records while persisting valid drafts', async () => {
    const backend = createMemoryStorage();
    const schema = z.object({ drafts: z.record(z.string(), z.string()) });
    const storage = createValidatedStorage(schema, backend);

    await backend.setItem('k', '{broken-json');
    expect(await storage.getItem('k')).toBeNull();

    await backend.setItem('k', JSON.stringify([1, 2, 3]));
    expect(await storage.getItem('k')).toBeNull();

    await backend.setItem('k', JSON.stringify({ state: { drafts: 'not-a-record' } }));
    expect(await storage.getItem('k')).toBeNull();

    await storage.setItem('k', { state: { drafts: { 'ch-1': 'hello' } }, version: 1 });
    expect(await storage.getItem('k')).toEqual({
      state: { drafts: { 'ch-1': 'hello' } },
      version: 1,
    });

    await storage.removeItem('k');
    expect(await storage.getItem('k')).toBeNull();
  });

  it('persists, clears, and bounds drafts by DOS_PROTECTION_LIMIT', () => {
    useDraftMessageStore.getState().setDraft('ch-1', 'hello world');
    expect(useDraftMessageStore.getState().getDraft('ch-1')).toBe('hello world');

    useDraftMessageStore
      .getState()
      .setDraft('ch-1', 'x'.repeat(DOS_PROTECTION_LIMIT + 1));
    expect(useDraftMessageStore.getState().getDraft('ch-1')).toBe('hello world');

    useDraftMessageStore.getState().setDraft('ch-1', '');
    expect(useDraftMessageStore.getState().getDraft('ch-1')).toBe('');

    useDraftMessageStore.getState().setDraft('ch-2', 'draft-2');
    useDraftMessageStore.getState().clearDraft('ch-2');
    expect(useDraftMessageStore.getState().getDraft('ch-2')).toBe('');
  });
});

describe('resetAllStores & session lifecycle cleanup', () => {
  it('clears all 10 domain stores when resetAllStores() is called', () => {
    populateAllStores();
    resetAllStores();
    expectAllStoresEmpty();
  });

  it('calls resetAllStores() on signOut and onExpired', async () => {
    const api = {
      userId: 'user-1',
      wsReconnect: {
        active: true,
        assertCanOpen: jest.fn(),
        recordOverload: jest.fn(),
        retire: jest.fn(),
      },
      onExpired: null as (() => void) | null,
      onRotated: null as (() => void) | null,
      saved: jest.fn(() => ({
        refreshToken: 'rt-1',
        sessionId: 'sess-1',
        userId: 'user-1',
      })),
      login: jest.fn(async () => ({
        kind: 'signed_in' as const,
        keys: {
          wrappedPrivateKey: 'V1JBUA==',
          keyDerivationSalt: 'U0FMVA==',
          keyDerivationAlg: 'argon2id',
        },
      })),
      logout: jest.fn(async () => {}),
    };

    const useSession = createSessionStore(
      () => api as unknown as ConcordApi,
    );
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession.getState().signIn('https://chat.example.test', 'a@b.c', 'pw');
    populateAllStores();
    await useSession.getState().signOut();
    expectAllStoresEmpty();

    await useSession.getState().signIn('https://chat.example.test', 'a@b.c', 'pw');
    populateAllStores();
    api.onExpired?.();
    expectAllStoresEmpty();
  });
});

describe('extended store coverage', () => {
  const TS = '2026-12-25T09:00:00Z';

  it('covers channelStore upsert, groups, and clearServer', () => {
    const ch = useChannelStore.getState();
    ch.setChannels('s1', [
      { id: 'c2', server_id: 's1', name: 'two', position: 2, type: 'text', created_at: TS, updated_at: TS },
    ]);
    ch.upsertChannel({
      id: 'c1',
      server_id: 's1',
      name: 'one',
      position: 1,
      type: 'text',
      created_at: TS,
      updated_at: TS,
    });
    expect(useChannelStore.getState().channelsByServer.get('s1')?.map(c => c.id)).toEqual([
      'c1',
      'c2',
    ]);
    ch.setGroups('s1', [
      { id: 'g2', server_id: 's1', name: 'Two', position: 2, created_at: TS, updated_at: TS },
      { id: 'g1', server_id: 's1', name: 'One', position: 1, created_at: TS, updated_at: TS },
    ]);
    expect(useChannelStore.getState().groupsByServer.get('s1')?.map(g => g.id)).toEqual([
      'g1',
      'g2',
    ]);
    ch.setActiveChannel('s1', 'c1');
    ch.clearServer('s1');
    expect(useChannelStore.getState().channelsByServer.has('s1')).toBe(false);
    expect(useChannelStore.getState().groupsByServer.has('s1')).toBe(false);
    expect(useChannelStore.getState().activeChannelByServer.has('s1')).toBe(false);
  });

  it('covers memberStore upsert, remove, presence no-op stability, and clearServer', () => {
    const m = useMemberStore.getState();
    m.upsertMember('s1', { userId: 'u1', username: 'alice', status: 'online', roles: [] });
    m.upsertMember('s1', { userId: 'u2', username: 'bob', status: 'offline', roles: [] });
    expect(useMemberStore.getState().membersByServer.get('s1')).toHaveLength(2);

    const beforeNoop = useMemberStore.getState().membersByServer;
    m.setMemberPresence('u1', 'online');
    expect(useMemberStore.getState().membersByServer).toBe(beforeNoop);

    m.removeMember('s1', 'u2');
    m.removeMember('missing-server', 'u2');
    expect(useMemberStore.getState().membersByServer.get('s1')).toHaveLength(1);
    m.clearServer('s1');
    expect(useMemberStore.getState().membersByServer.has('s1')).toBe(false);
  });

  it('covers permissionStore clearChannel and clearServer eviction of mapped channels', () => {
    const p = usePermissionStore.getState();
    p.setServerPermissions('s1', String(SEND_MESSAGES));
    p.setChannelPermissions('c1', String(MANAGE_CHANNELS), 's1');
    p.setChannelPermissions('c2', String(MANAGE_CHANNELS), 's2');

    p.clearChannel('c2');
    expect(usePermissionStore.getState().channelPermissions.has('c2')).toBe(false);

    p.clearServer('s1');
    expect(usePermissionStore.getState().serverPermissions.has('s1')).toBe(false);
    expect(usePermissionStore.getState().channelPermissions.has('c1')).toBe(false);
  });

  it('covers friendStore requests, presence, block, and unblock', () => {
    const f = useFriendStore.getState();
    f.setFriends([{ userId: 'u1', username: 'alice', status: 'offline' }]);
    f.upsertFriend({ userId: 'u2', username: 'bob', status: 'online' });
    f.setFriendPresence('u1', 'dnd');
    expect(useFriendStore.getState().friends.find(x => x.userId === 'u1')?.status).toBe('dnd');
    f.removeFriend('u2');
    expect(useFriendStore.getState().friends).toHaveLength(1);

    f.setIncomingRequests([
      { id: 'r1', fromUserId: 'u3', fromUsername: 'carol', createdAt: TS },
    ]);
    f.addIncomingRequest({ id: 'r2', fromUserId: 'u4', fromUsername: 'dan', createdAt: TS });
    f.removeIncomingRequest('r1');
    expect(useFriendStore.getState().incomingRequests.map(r => r.id)).toEqual(['r2']);

    f.setOutgoingRequests([
      { id: 'o1', fromUserId: 'me', fromUsername: 'me', toUserId: 'u5', toUsername: 'eve', createdAt: TS },
    ]);
    f.removeOutgoingRequest('o1');
    expect(useFriendStore.getState().outgoingRequests).toHaveLength(0);

    f.setBlockedUserIds(['u9']);
    f.blockUser('u1');
    expect(useFriendStore.getState().blockedUserIds.has('u1')).toBe(true);
    expect(useFriendStore.getState().friends).toHaveLength(0);
    f.unblockUser('u1');
    expect(useFriendStore.getState().blockedUserIds.has('u1')).toBe(false);
  });

  it('covers dmStore update, hide, purge, invalid timestamp sorting, and serverStore folder cleanup', () => {
    const dm = useDMStore.getState();
    dm.setConversations([
      {
        id: 'd1',
        isGroup: false,
        isPersonal: false,
        name: null,
        participants: [],
        lastMessage: null,
        unreadCount: 0,
        createdAt: 'not-a-date',
      },
      {
        id: 'd2',
        isGroup: false,
        isPersonal: false,
        name: null,
        participants: [],
        lastMessage: null,
        unreadCount: 0,
        createdAt: TS,
      },
    ]);
    dm.updateConversation('d1', { unreadCount: 3 });
    dm.setActiveConversation('d1');
    dm.hideConversation('d1');
    expect(useDMStore.getState().activeConversationId).toBeNull();
    dm.purgeConversation('d2');
    expect(useDMStore.getState().conversations).toHaveLength(0);

    const s = useServerStore.getState();
    s.upsertServer({ id: 's1', name: 'One', role: 'owner', owner_id: 'u1', created_at: TS, updated_at: TS } as never);
    s.updateServer('s1', { name: 'One Updated' });
    s.setFolders([{ id: 'f1', name: 'Main', serverIds: ['s1', 's2'] }]);
    s.setActiveServer('s1');
    s.removeServer('s1');
    expect(useServerStore.getState().activeServerId).toBeNull();
    expect(useServerStore.getState().folders[0].serverIds).toEqual(['s2']);
  });

  it('covers unreadStore NaN guard, draftMessageStore prototype keys, and storage backend rejection', async () => {
    useUnreadStore.getState().setUnread('scope-nan', Number.NaN, Number.NaN);
    expect(useUnreadStore.getState().byScope.has('scope-nan')).toBe(false);
    useUnreadStore.getState().markRead('missing-scope');

    const d = useDraftMessageStore.getState();
    d.setDraft('__proto__', 'evil');
    d.setDraft('constructor', 'evil');
    d.setDraft('prototype', 'evil');
    expect(d.getDraft('__proto__')).toBe('');
    expect(d.getDraft('toString')).toBe('');
    d.clearDraft('toString');

    const failingBackend = {
      getItem: jest.fn(async () => {
        throw new Error('storage down');
      }),
      setItem: jest.fn(async () => {}),
      removeItem: jest.fn(async () => {}),
    };
    const storage = createValidatedStorage(z.object({ drafts: z.record(z.string(), z.string()) }), failingBackend);
    expect(await storage.getItem('k')).toBeNull();
  });
});
