import { ApiError, ConcordApi, type Fetch } from '../core/ConcordApi';
import { e2eeService } from '../e2ee/e2eeService';
import { E2EEKeyUnavailableError } from '../protocol/e2eeErrors';
import { dmPreviewCache } from '../services/dmPreviewCache';
import {
  addGroupMember,
  createGroupDm,
  deleteGroup,
  ensureDmKey,
  ensurePersonalThreadKey,
  handleKeyRevocationRotation,
  hideConversation,
  hydrateConversations,
  leaveGroup,
  markConversationRemoved,
  openDm,
  openPersonalThread,
  refreshConversation,
  removeGroupMember,
  renameGroup,
  resetDmServiceState,
  scheduleConversationHydration,
  updateMemberRole,
} from '../services/dmService';
import { type DMConversation, useDMStore } from '../stores/dmStore';

function makeConv(overrides: Partial<DMConversation> = {}): DMConversation {
  return {
    id: 'conv-1',
    isGroup: true,
    isPersonal: false,
    name: 'Team',
    participants: [
      { userId: 'self', username: 'me', role: 'admin' },
      { userId: 'peer-1', username: 'alice', role: 'member' },
    ],
    lastMessage: null,
    unreadCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function mockApi(overrides: Partial<Record<keyof ConcordApi, unknown>> = {}) {
  return {
    userId: 'self',
    listDmConversations: jest.fn().mockResolvedValue([makeConv()]),
    getDmConversation: jest
      .fn()
      .mockResolvedValue(makeConv({ name: 'Refreshed' })),
    openDmConversation: jest
      .fn()
      .mockResolvedValue(makeConv({ isGroup: false })),
    openPersonalThread: jest.fn().mockResolvedValue(
      makeConv({
        id: 'personal-1',
        isGroup: false,
        isPersonal: true,
        participants: [{ userId: 'self', username: 'me' }],
      }),
    ),
    createGroupDm: jest.fn().mockResolvedValue(makeConv()),
    addGroupMember: jest.fn().mockResolvedValue(
      makeConv({
        participants: [
          { userId: 'self', username: 'me', role: 'admin' },
          { userId: 'peer-1', username: 'alice', role: 'member' },
          { userId: 'peer-2', username: 'bob', role: 'member' },
        ],
      }),
    ),
    removeGroupMember: jest.fn().mockResolvedValue(undefined),
    updateGroupDm: jest.fn().mockResolvedValue(undefined),
    updateGroupMemberRole: jest.fn().mockResolvedValue(undefined),
    deleteGroupDm: jest.fn().mockResolvedValue(undefined),
    hideDmConversation: jest.fn().mockResolvedValue(undefined),
    e2eeRawRequest: jest
      .fn()
      .mockImplementation((method: string, path: string) => {
        if (method === 'GET' && path.endsWith('/public-key')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            retryAfter: null,
            data: { public_key: 'pk-b64', key_version: 2 },
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          retryAfter: null,
          data: {},
        });
      }),
    ...overrides,
  } as unknown as ConcordApi;
}

describe('dmService', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    resetDmServiceState();
    dmPreviewCache.clear();
    useDMStore.getState().reset();
  });

  it('coalesces activity per client and releases failed reads for retry', async () => {
    const snapshot = jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ conversations: [makeConv()], serverOrdered: true });
    const api = mockApi({ listDmConversationSnapshot: snapshot });
    const first = scheduleConversationHydration(api);
    expect(scheduleConversationHydration(api)).toBe(first);
    await expect(first).rejects.toThrow('offline');
    expect(snapshot).toHaveBeenCalledTimes(1);
    await expect(scheduleConversationHydration(api)).resolves.toEqual([
      makeConv(),
    ]);
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(useDMStore.getState().preserveServerOrder).toBe(true);
  });

  it.each([hydrateConversations, scheduleConversationHydration])(
    'shares the original removal baseline with a caller joining after a kick via %p',
    async start => {
      const kept = makeConv({ id: 'kept' });
      const snapshot = jest.fn().mockResolvedValue({
        conversations: [makeConv(), kept],
        serverOrdered: true,
      });
      const api = mockApi({ listDmConversationSnapshot: snapshot });
      const first = start(api);
      markConversationRemoved('conv-1');
      const late = hydrateConversations(api);
      expect(late).toBe(first);
      expect(scheduleConversationHydration(api)).toBe(first);
      await expect(late).resolves.toEqual([kept]);
      expect(snapshot).toHaveBeenCalledTimes(1);
      expect(useDMStore.getState().conversations).toEqual([kept]);
    },
  );

  it('keeps a purged row out when a shared traversal needs a retry and that retry fails', async () => {
    const kept = makeConv({ id: 'kept' });
    const store = useDMStore.getState();
    store.setConversations([makeConv(), kept]);
    const stale = Promise.resolve({
      conversations: [makeConv(), kept],
      serverOrdered: true,
    });
    const snapshot = jest.fn().mockReturnValue(stale);
    const api = mockApi({ listDmConversationSnapshot: snapshot });
    const first = hydrateConversations(api);
    markConversationRemoved('conv-1');
    store.purgeConversation('conv-1');
    const late = hydrateConversations(api);
    snapshot.mockRejectedValue(new Error('offline'));
    const results = await Promise.allSettled([first, late]);
    expect(results.map(result => result.status)).toEqual([
      'rejected',
      'rejected',
    ]);
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(useDMStore.getState().conversations).toEqual([kept]);

    snapshot.mockResolvedValue({ conversations: [kept], serverOrdered: true });
    await expect(hydrateConversations(api)).resolves.toEqual([kept]);
    expect(snapshot).toHaveBeenCalledTimes(3);
  });

  it('starts a new hydration on reconnect and ignores the late prior result', async () => {
    let generation = 0;
    let finish!: (rows: DMConversation[]) => void;
    const api = mockApi({
      listDmConversations: jest
        .fn()
        .mockResolvedValueOnce([makeConv()])
        .mockImplementationOnce(
          () =>
            new Promise<DMConversation[]>(resolve => {
              finish = resolve;
            }),
        ),
    });
    Object.defineProperty(api, 'collectionGeneration', {
      get: () => generation,
    });
    const old = hydrateConversations(api);
    generation += 1;
    const next = hydrateConversations(api);
    expect(next).not.toBe(old);
    await expect(old).resolves.toEqual([]);
    expect(useDMStore.getState().conversations).toEqual([]);
    expect(scheduleConversationHydration(api)).toBe(next);
    const kept = makeConv({ id: 'new' });
    finish([kept]);
    await expect(next).resolves.toEqual([kept]);
  });

  it('never adopts a direct API projection that started before removal', async () => {
    const response = (body: unknown) =>
      ({
        ok: true,
        status: 200,
        json: async () => body,
      }) as Response;
    let finish!: (page: Response) => void;
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ features: { collectionPagesV1: true } }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>(resolve => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce(
        response({ conversations: [], next_cursor: null }),
      );
    const api = new ConcordApi(
      'https://api.example.test',
      'machine',
      fetchImpl as Fetch,
    );
    const external = api.listDmConversations();
    await new Promise<void>(resolve => setImmediate(resolve));
    markConversationRemoved('conv-1');
    useDMStore.getState().purgeConversation('conv-1');
    const current = hydrateConversations(api);
    finish(response({ conversations: [{ id: 'conv-1' }], next_cursor: null }));
    await expect(external).resolves.toHaveLength(1);
    await expect(current).resolves.toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(useDMStore.getState().conversations).toEqual([]);
  });

  it('drops work queued before reset without clearing the next session queue', async () => {
    const api = mockApi();
    const old = scheduleConversationHydration(api);
    resetDmServiceState();
    const next = scheduleConversationHydration(api);
    expect(next).not.toBe(old);
    await expect(old).resolves.toEqual([]);
    await expect(next).resolves.toEqual([makeConv()]);
    expect(api.listDmConversations).toHaveBeenCalledTimes(1);
  });

  it('does not publish a snapshot that arrives after logout', async () => {
    let resolve!: (v: DMConversation[]) => void;
    const api = mockApi({
      listDmConversations: () =>
        new Promise<DMConversation[]>(done => {
          resolve = done;
        }),
    });
    const pending = hydrateConversations(api);
    resetDmServiceState();
    resolve([makeConv()]);
    await expect(pending).resolves.toEqual([]);
    expect(useDMStore.getState().conversations).toEqual([]);
  });

  it('keeps newer live state after both attempts conflict with activity', async () => {
    const store = useDMStore.getState();
    store.setConversations([makeConv()]);
    const snapshot = jest.fn(async () => {
      store.incrementUnread('conv-1');
      return { conversations: [makeConv()], serverOrdered: true };
    });
    const result = await hydrateConversations(
      mockApi({ listDmConversationSnapshot: snapshot }),
    );
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(result[0].unreadCount).toBe(2);
    expect(useDMStore.getState().preserveServerOrder).toBe(false);
  });

  it('preserves negotiated server order while retaining the legacy list fallback', async () => {
    const first = makeConv({
      id: 'deferred-first',
      createdAt: '2020-01-01T00:00:00.000Z',
      lastMessageDeferred: true,
    });
    const second = makeConv({
      id: 'newer-created-second',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const snapshot = jest.fn().mockResolvedValue({
      conversations: [first, second],
      serverOrdered: true,
    });
    const api = mockApi({ listDmConversationSnapshot: snapshot });

    await hydrateConversations(api);
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(useDMStore.getState().conversations.map(c => c.id)).toEqual([
      'deferred-first',
      'newer-created-second',
    ]);
    expect(useDMStore.getState().preserveServerOrder).toBe(true);

    const legacyApi = mockApi({
      listDmConversations: jest.fn().mockResolvedValue([first, second]),
    });
    await hydrateConversations(legacyApi);
    expect(useDMStore.getState().conversations.map(c => c.id)).toEqual([
      'newer-created-second',
      'deferred-first',
    ]);
    expect(useDMStore.getState().preserveServerOrder).toBe(false);
  });
  it('hydrates conversations into dmStore and excludes terminally removed ones', async () => {
    const api = mockApi();
    const list = await hydrateConversations(api);
    expect(list).toHaveLength(1);
    expect(useDMStore.getState().conversations).toHaveLength(1);

    let resolveList: ((v: DMConversation[]) => void) | undefined;
    const raceApi = mockApi({
      listDmConversations: jest.fn().mockImplementation(
        () =>
          new Promise<DMConversation[]>(resolve => {
            resolveList = resolve;
          }),
      ),
    });
    const pending = hydrateConversations(raceApi);
    markConversationRemoved('conv-1');
    resolveList?.([makeConv({ id: 'conv-1' }), makeConv({ id: 'conv-2' })]);
    const filtered = await pending;
    expect(filtered.map(c => c.id)).toEqual(['conv-2']);

    // Intervening realtime upsert retries hydration instead of overwriting
    let resolveFirst: ((v: DMConversation[]) => void) | undefined;
    const retryApi = mockApi({
      listDmConversations: jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<DMConversation[]>(resolve => {
              resolveFirst = resolve;
            }),
        )
        .mockResolvedValueOnce([
          makeConv({ id: 'conv-live' }),
          makeConv({ id: 'conv-2' }),
        ]),
    });
    const retryPromise = hydrateConversations(retryApi);
    useDMStore.getState().upsertConversation(makeConv({ id: 'conv-live' }));
    resolveFirst?.([makeConv({ id: 'conv-stale' })]);
    const retried = await retryPromise;
    expect(retryApi.listDmConversations).toHaveBeenCalledTimes(2);
    expect(retried.map(c => c.id)).toEqual(['conv-live', 'conv-2']);
  });

  it('ensureDmKey initializes keys only when pending === true', async () => {
    const api = mockApi();
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    jest
      .spyOn(e2eeService, 'getChannelKeyMaterial')
      .mockRejectedValueOnce(new E2EEKeyUnavailableError('NO_KEY_YET', true));
    jest.spyOn(e2eeService, 'createChannelKeys').mockResolvedValueOnce(
      new Map([
        ['self', 'wrap-self'],
        ['peer-1', 'wrap-peer'],
      ]),
    );
    const invSpy = jest
      .spyOn(e2eeService, 'invalidateChannelKey')
      .mockImplementation(() => {});

    await ensureDmKey(api, 'conv-1', ['self', 'peer-1']);
    expect(api.e2eeRawRequest).toHaveBeenCalledWith(
      'POST',
      '/e2ee/keys/conv-1',
      {
        wrapped_keys: { self: 'wrap-self', 'peer-1': 'wrap-peer' },
        key_version: 1,
        wrapped_key_versions: { self: 2, 'peer-1': 2 },
      },
    );
    expect(invSpy).toHaveBeenCalledWith('conv-1');

    // Non-pending error rethrows instead of creating keys.
    jest
      .spyOn(e2eeService, 'getChannelKeyMaterial')
      .mockRejectedValueOnce(new E2EEKeyUnavailableError('NO_KEY_YET', false));
    await expect(
      ensureDmKey(api, 'conv-1', ['self', 'peer-1']),
    ).rejects.toThrow(E2EEKeyUnavailableError);
  });

  it('ensurePersonalThreadKey initializes on NO_KEY_YET even when pending is false', async () => {
    const api = mockApi();
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    jest
      .spyOn(e2eeService, 'getChannelKeyMaterial')
      .mockRejectedValueOnce(new E2EEKeyUnavailableError('NO_KEY_YET', false));
    jest
      .spyOn(e2eeService, 'createChannelKeys')
      .mockResolvedValueOnce(new Map([['self', 'wrap-self']]));
    jest
      .spyOn(e2eeService, 'invalidateChannelKey')
      .mockImplementation(() => {});

    await ensurePersonalThreadKey(api, 'personal-1');
    expect(api.e2eeRawRequest).toHaveBeenCalledWith(
      'POST',
      '/e2ee/keys/personal-1',
      {
        wrapped_keys: { self: 'wrap-self' },
        key_version: 1,
        wrapped_key_versions: { self: 2 },
      },
    );
  });

  it('suppresses retries after 429 Retry-After header (including 0)', async () => {
    const api = mockApi({
      e2eeRawRequest: jest.fn().mockImplementation((method: string) => {
        if (method === 'GET') {
          return Promise.resolve({
            ok: true,
            status: 200,
            retryAfter: null,
            data: { public_key: 'pk', key_version: 1 },
          });
        }
        return Promise.resolve({
          ok: false,
          status: 429,
          retryAfter: '30',
          data: {},
        });
      }),
    });
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    jest
      .spyOn(e2eeService, 'getChannelKeyMaterial')
      .mockRejectedValue(new E2EEKeyUnavailableError('NO_KEY_YET', true));
    jest
      .spyOn(e2eeService, 'createChannelKeys')
      .mockResolvedValue(new Map([['self', 'w']]));

    await ensureDmKey(api, 'conv-rl', ['self']);
    const callsAfterFirst = (api.e2eeRawRequest as jest.Mock).mock.calls.length;
    await ensureDmKey(api, 'conv-rl', ['self']);
    expect((api.e2eeRawRequest as jest.Mock).mock.calls).toHaveLength(
      callsAfterFirst,
    );
  });

  it('openDm, openPersonalThread, and createGroupDm upsert conversations', async () => {
    const api = mockApi();
    jest
      .spyOn(e2eeService, 'getChannelKeyMaterial')
      .mockResolvedValue({ channelKey: 'h' as never, keyVersion: 1 });

    await openDm(api, 'peer-1');
    await openPersonalThread(api);
    await createGroupDm(api, ['peer-1'], 'Group');
    expect(useDMStore.getState().conversations).toHaveLength(2);
  });

  it('addGroupMember upserts and rotates DM key using rotation guard', async () => {
    const api = mockApi();
    jest
      .spyOn(e2eeService, 'createChannelRotationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    const rotateSpy = jest
      .spyOn(e2eeService, 'rotateDMKey')
      .mockResolvedValue({ ok: true, status: 200, retryAfter: null, data: {} });

    await addGroupMember(api, 'conv-1', 'peer-2');
    expect(rotateSpy).toHaveBeenCalledWith(
      'conv-1',
      ['self', 'peer-1', 'peer-2'],
      expect.any(Object),
    );

    rotateSpy.mockResolvedValueOnce({
      ok: false,
      status: 503,
      retryAfter: null,
      data: {},
    });
    await expect(addGroupMember(api, 'conv-1', 'peer-2')).rejects.toThrow(
      ApiError,
    );
  });

  it('removeGroupMember captures pre-DELETE version and passes expectedNextVersion', async () => {
    useDMStore.getState().setConversations([makeConv()]);
    const api = mockApi();
    jest
      .spyOn(e2eeService, 'getChannelKeyMaterial')
      .mockResolvedValueOnce({ channelKey: 'h' as never, keyVersion: 4 });
    jest
      .spyOn(e2eeService, 'invalidateChannelKey')
      .mockImplementation(() => {});
    jest
      .spyOn(e2eeService, 'createChannelRotationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    const rotateSpy = jest
      .spyOn(e2eeService, 'rotateDMKey')
      .mockResolvedValue({ ok: true, status: 200, retryAfter: null, data: {} });

    await removeGroupMember(api, 'conv-1', 'peer-1');
    expect(api.removeGroupMember).toHaveBeenCalledWith('conv-1', 'peer-1');
    expect(rotateSpy).toHaveBeenCalledWith(
      'conv-1',
      ['self'],
      expect.any(Object),
      5,
    );
    expect(useDMStore.getState().conversations[0].participants).toHaveLength(1);
  });

  it('leaveGroup revokes channel access terminally and never calls rotateDMKey', async () => {
    useDMStore.getState().setConversations([makeConv()]);
    const api = mockApi();
    const revokeSpy = jest
      .spyOn(e2eeService, 'revokeChannelAccess')
      .mockImplementation(() => {});
    const rotateSpy = jest.spyOn(e2eeService, 'rotateDMKey');

    await leaveGroup(api, 'conv-1');
    expect(api.removeGroupMember).toHaveBeenCalledWith('conv-1', 'self');
    expect(revokeSpy).toHaveBeenCalledWith('conv-1');
    expect(rotateSpy).not.toHaveBeenCalled();
    expect(useDMStore.getState().conversations).toHaveLength(0);
  });

  it('renameGroup and updateMemberRole mutate dmStore locally', async () => {
    useDMStore.getState().setConversations([makeConv()]);
    const api = mockApi();
    await renameGroup(api, 'conv-1', '  New Name  ');
    expect(useDMStore.getState().conversations[0].name).toBe('New Name');

    await updateMemberRole(api, 'conv-1', 'peer-1', 'admin');
    const peer = useDMStore
      .getState()
      .conversations[0].participants.find(p => p.userId === 'peer-1');
    expect(peer?.role).toBe('admin');
  });

  it('deleteGroup revokes access and purges store', async () => {
    useDMStore.getState().setConversations([makeConv()]);
    const api = mockApi();
    const revokeSpy = jest
      .spyOn(e2eeService, 'revokeChannelAccess')
      .mockImplementation(() => {});

    await deleteGroup(api, 'conv-1');
    expect(revokeSpy).toHaveBeenCalledWith('conv-1');
    expect(useDMStore.getState().conversations).toHaveLength(0);
  });

  it('hideConversation uses non-terminal invalidation and refetches on API failure', async () => {
    useDMStore.getState().setConversations([makeConv()]);
    const api = mockApi({
      hideDmConversation: jest
        .fn()
        .mockRejectedValueOnce(new ApiError(500, 'FAIL')),
    });
    const invSpy = jest
      .spyOn(e2eeService, 'invalidateChannelKey')
      .mockImplementation(() => {});
    const revokeSpy = jest.spyOn(e2eeService, 'revokeChannelAccess');

    await expect(hideConversation(api, 'conv-1')).rejects.toThrow(ApiError);
    expect(invSpy).toHaveBeenCalledWith('conv-1');
    expect(revokeSpy).not.toHaveBeenCalled();
    expect(api.listDmConversations).toHaveBeenCalledTimes(1);
    expect(useDMStore.getState().conversations).toHaveLength(1);
  });

  it('handleKeyRevocationRotation claims successor epoch or rotates DM key', async () => {
    useDMStore.getState().setConversations([makeConv()]);
    const api = mockApi();
    jest
      .spyOn(e2eeService, 'createChannelRotationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    const claimSpy = jest
      .spyOn(e2eeService, 'claimDMSuccessorEpoch')
      .mockResolvedValue('claimed');
    const rotateSpy = jest
      .spyOn(e2eeService, 'rotateDMKey')
      .mockResolvedValue({ ok: true, status: 200, retryAfter: null, data: {} });

    await handleKeyRevocationRotation(api, 'conv-1', 2, 3);
    expect(claimSpy).toHaveBeenCalledWith(
      'conv-1',
      ['self', 'peer-1'],
      3,
      expect.any(Object),
    );

    await handleKeyRevocationRotation(api, 'conv-1', 3);
    expect(rotateSpy).toHaveBeenCalledWith(
      'conv-1',
      ['self', 'peer-1'],
      expect.any(Object),
      4,
    );

    // Unknown conversation is a no-op
    await handleKeyRevocationRotation(api, 'missing-conv', 1);
    expect(rotateSpy).toHaveBeenCalledTimes(1);
  });

  it('refreshConversation updates dmStore and fences against markConversationRemoved', async () => {
    const api = mockApi();
    const conv = await refreshConversation(api, 'conv-1');
    expect(conv?.name).toBe('Refreshed');
    expect(useDMStore.getState().conversations[0].name).toBe('Refreshed');

    let resolveGet: ((v: DMConversation) => void) | undefined;
    const raceApi = mockApi({
      getDmConversation: jest.fn().mockImplementation(
        () =>
          new Promise<DMConversation>(resolve => {
            resolveGet = resolve;
          }),
      ),
    });
    useDMStore.getState().purgeConversation('conv-1');
    const pending = refreshConversation(raceApi, 'conv-1');
    await Promise.resolve();
    markConversationRemoved('conv-1');
    resolveGet?.(makeConv({ name: 'Zombie' }));
    expect(await pending).toBeUndefined();
    expect(useDMStore.getState().conversations).toHaveLength(0);

    // Intervening realtime message retries single-conversation refresh
    let resolveStale: ((v: DMConversation) => void) | undefined;
    const retryConvApi = mockApi({
      getDmConversation: jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<DMConversation>(resolve => {
              resolveStale = resolve;
            }),
        )
        .mockResolvedValueOnce(makeConv({ name: 'Fresh', unreadCount: 1 })),
    });
    const refreshRetry = refreshConversation(retryConvApi, 'conv-1');
    await Promise.resolve();
    useDMStore.getState().upsertConversation(makeConv({ name: 'Interim' }));
    resolveStale?.(makeConv({ name: 'Stale' }));
    const refreshed = await refreshRetry;
    expect(retryConvApi.getDmConversation).toHaveBeenCalledTimes(2);
    expect(refreshed?.name).toBe('Fresh');
  });

  it('fences queued serialized tasks across resetDmServiceState', async () => {
    useDMStore.getState().setConversations([makeConv()]);
    let resolveFirst: (() => void) | undefined;
    const api = mockApi({
      updateGroupDm: jest.fn().mockImplementation(
        () =>
          new Promise<void>(resolve => {
            resolveFirst = resolve;
          }),
      ),
    });

    const first = renameGroup(api, 'conv-1', 'First');
    const second = renameGroup(api, 'conv-1', 'Second');
    await Promise.resolve();
    resetDmServiceState();
    resolveFirst?.();
    await Promise.all([first, second]);

    expect(api.updateGroupDm).toHaveBeenCalledTimes(1);
    expect(useDMStore.getState().conversations[0].name).toBe('Team');
  });

  it('handles 409 already-initialized and 429 HTTP-date Retry-After cleanly', async () => {
    const api = mockApi({
      e2eeRawRequest: jest.fn().mockImplementation((method: string) => {
        if (method === 'GET') {
          return Promise.resolve({
            ok: true,
            status: 200,
            retryAfter: null,
            data: { public_key: 'pk', key_version: 1 },
          });
        }
        return Promise.resolve({
          ok: false,
          status: 409,
          retryAfter: null,
          data: {},
        });
      }),
    });
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    jest
      .spyOn(e2eeService, 'getChannelKeyMaterial')
      .mockRejectedValueOnce(new E2EEKeyUnavailableError('NO_KEY_YET', true));
    jest
      .spyOn(e2eeService, 'createChannelKeys')
      .mockResolvedValueOnce(new Map([['self', 'w']]));
    const invSpy = jest
      .spyOn(e2eeService, 'invalidateChannelKey')
      .mockImplementation(() => {});

    await ensureDmKey(api, 'conv-409', ['self']);
    expect(invSpy).toHaveBeenCalledWith('conv-409');

    const futureDate = new Date(Date.now() + 30_000).toUTCString();
    const failApi = mockApi({
      e2eeRawRequest: jest.fn().mockResolvedValue({
        ok: false,
        status: 429,
        retryAfter: futureDate,
        data: {},
      }),
    });
    jest
      .spyOn(e2eeService, 'getChannelKeyMaterial')
      .mockRejectedValue(new E2EEKeyUnavailableError('NO_KEY_YET', true));
    await expect(
      ensureDmKey(failApi, 'conv-pk-fail', ['self']),
    ).rejects.toThrow(ApiError);
    await expect(
      ensureDmKey(failApi, 'conv-pk-fail', ['self']),
    ).rejects.toThrow('Concord API 429 PUBLIC_KEY_RATE_LIMITED');
  });
});
