import type { ConcordApi } from '../core/ConcordApi';
import {
  acceptFriendRequest,
  blockUser,
  declineFriendRequest,
  hydrateFriends,
  removeFriend,
  resetFriendServiceState,
  searchUsers,
  sendFriendRequest,
} from '../services/friendService';
import { useFriendStore } from '../stores/friendStore';

function mockApi(overrides: Partial<Record<keyof ConcordApi, unknown>> = {}) {
  return {
    userId: 'self',
    listFriends: jest.fn().mockResolvedValue([
      { userId: 'u-1', username: 'alice', status: 'offline' },
    ]),
    listFriendRequests: jest.fn().mockResolvedValue({
      incoming: [
        {
          id: 'req-in',
          fromUserId: 'u-2',
          fromUsername: 'bob',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      outgoing: [
        {
          id: 'req-out',
          fromUserId: 'self',
          fromUsername: 'me',
          toUserId: 'u-3',
          toUsername: 'carol',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    }),
    searchUsers: jest.fn().mockResolvedValue([
      { id: 'u-4', username: 'dave' },
    ]),
    sendFriendRequest: jest.fn().mockResolvedValue({
      id: 'req-new',
      status: 'pending',
      createdAt: '2026-01-02T00:00:00Z',
    }),
    respondFriendRequest: jest.fn().mockResolvedValue(undefined),
    removeFriend: jest.fn().mockResolvedValue(undefined),
    blockUser: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as ConcordApi;
}

describe('friendService', () => {
  beforeEach(() => {
    useFriendStore.getState().reset();
  });

  it('hydrates friends and preserves existing non-offline presence', async () => {
    useFriendStore.getState().setFriends([
      { userId: 'u-1', username: 'alice', status: 'online' },
    ]);
    const api = mockApi();
    await hydrateFriends(api);

    const state = useFriendStore.getState();
    expect(state.friends[0].status).toBe('online');
    expect(state.incomingRequests).toHaveLength(1);
    expect(state.outgoingRequests).toHaveLength(1);
  });

  it('searches users via api', async () => {
    const api = mockApi();
    const hits = await searchUsers(api, 'dave');
    expect(hits).toEqual([{ id: 'u-4', username: 'dave' }]);
  });

  it('adds pending outgoing request or refreshes on auto-accept', async () => {
    const api = mockApi();
    await sendFriendRequest(api, { username: ' eve ' });
    expect(useFriendStore.getState().outgoingRequests).toHaveLength(1);
    expect(useFriendStore.getState().outgoingRequests[0].toUsername).toBe('eve');

    const autoApi = mockApi({
      sendFriendRequest: jest.fn().mockResolvedValue({
        id: 'req-auto',
        status: 'accepted',
        createdAt: '2026-01-02T00:00:00Z',
      }),
    });
    await sendFriendRequest(autoApi, { userId: 'u-1' });
    expect(autoApi.listFriends).toHaveBeenCalledTimes(1);

    // Delayed pending response does not re-add request if already accepted via WS
    useFriendStore.getState().setFriends([
      { userId: 'u-9', username: 'eve', status: 'online' },
    ]);
    await sendFriendRequest(api, { username: 'eve' });
    expect(
      useFriendStore.getState().outgoingRequests.map(r => r.toUsername),
    ).toEqual(['carol']);
    // Fresh check for a second userId-matched friend
    useFriendStore.getState().setOutgoingRequests([]);
    await sendFriendRequest(api, { userId: 'u-9' });
    expect(useFriendStore.getState().outgoingRequests).toHaveLength(0);
  });

  it('accepts and declines incoming requests', async () => {
    const api = mockApi({
      listFriendRequests: jest.fn().mockResolvedValue({
        incoming: [
          {
            id: 'req-2',
            fromUserId: 'u-3',
            fromUsername: 'carol',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
        outgoing: [],
      }),
    });
    useFriendStore.getState().setIncomingRequests([
      {
        id: 'req-1',
        fromUserId: 'u-2',
        fromUsername: 'bob',
        createdAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'req-2',
        fromUserId: 'u-3',
        fromUsername: 'carol',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]);

    await acceptFriendRequest(api, 'req-1');
    expect(api.respondFriendRequest).toHaveBeenCalledWith('req-1', 'accept');
    expect(
      useFriendStore.getState().incomingRequests.map(r => r.id),
    ).toEqual(['req-2']);

    await declineFriendRequest(api, 'req-2');
    expect(api.respondFriendRequest).toHaveBeenCalledWith('req-2', 'decline');
    expect(useFriendStore.getState().incomingRequests).toHaveLength(0);
  });

  it('removes friends and tracks blocks in-session', async () => {
    useFriendStore.getState().setFriends([
      { userId: 'u-1', username: 'alice', status: 'online' },
      { userId: 'u-2', username: 'bob', status: 'offline' },
    ]);
    const api = mockApi();

    await removeFriend(api, 'u-1');
    expect(useFriendStore.getState().friends.map(f => f.userId)).toEqual(['u-2']);

    await blockUser(api, 'u-2');
    expect(useFriendStore.getState().friends).toHaveLength(0);
    expect(useFriendStore.getState().blockedUserIds.has('u-2')).toBe(true);
  });

  it('fences in-flight hydrateFriends writes after resetFriendServiceState', async () => {
    let resolveFriends: ((v: unknown) => void) | undefined;
    const api = mockApi({
      listFriends: jest.fn().mockImplementation(
        () =>
          new Promise(resolve => {
            resolveFriends = resolve;
          }),
      ),
    });

    const p = hydrateFriends(api);
    resetFriendServiceState();
    resolveFriends?.([{ userId: 'u-1', username: 'alice', status: 'offline' }]);
    await p;

    expect(useFriendStore.getState().friends).toHaveLength(0);
  });

  it('retries hydrateFriends once when an intervening realtime mutation invalidates the snapshot', async () => {
    let resolveFirst: ((v: unknown) => void) | undefined;
    const listFriends = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce([
        { userId: 'u-live', username: 'zoe', status: 'offline' },
        { userId: 'u-existing', username: 'alice', status: 'offline' },
      ]);
    const api = mockApi({ listFriends });

    const p = hydrateFriends(api);
    useFriendStore.getState().upsertFriend({
      userId: 'u-live',
      username: 'zoe',
      status: 'online',
    });
    resolveFirst?.([{ userId: 'u-old', username: 'stale', status: 'offline' }]);
    await p;

    expect(listFriends).toHaveBeenCalledTimes(2);
    expect(useFriendStore.getState().friends.map(f => f.userId)).toEqual([
      'u-live',
      'u-existing',
    ]);
  });
});
