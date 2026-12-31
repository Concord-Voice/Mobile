/**
 * DM & Group DM orchestration service.
 *
 * Serializes per-conversation mutations, enforces lifecycle fencing and 429
 * Retry-After suppression, and coordinates E2EE key creation/rotation with
 * the control-plane REST contract.
 */
import { ApiError, type ConcordApi } from '../core/ConcordApi';
import {
  type E2EEChannelOperationGuard,
  e2eeService,
} from '../e2ee/e2eeService';
import {
  E2EEKeyUnavailableError,
  isPendingKeyError,
} from '../protocol/e2eeErrors';
import { type DMConversation, useDMStore } from '../stores/dmStore';
import { dmPreviewCache } from './dmPreviewCache';

interface KeyBundleEntry {
  publicKey: string;
  keyVersion: number;
}

const DEFAULT_RATE_LIMIT_MS = 10_000;
const MAX_RATE_LIMIT_MS = 60_000;

let lifecycleGeneration = 0;
const conversationQueues = new Map<string, Promise<unknown>>();
const conversationGenerations = new Map<string, number>();
const retryAfterUntil = new Map<string, number>();
let hydrationScope = new AbortController();
let conversationHydrations = new WeakMap<
  ConcordApi,
  { collectionGeneration: number; task: Promise<DMConversation[]> }
>();

export function resetDmServiceState(): void {
  lifecycleGeneration += 1;
  conversationQueues.clear();
  conversationGenerations.clear();
  retryAfterUntil.clear();
  hydrationScope.abort();
  hydrationScope = new AbortController();
  conversationHydrations = new WeakMap();
}

function getConversationGeneration(conversationId: string): number {
  return conversationGenerations.get(conversationId) ?? 0;
}

/**
 * Advances a conversation's generation after terminal removal (self-leave,
 * kick, group delete) so in-flight refreshes never resurrect it.
 */
export function markConversationRemoved(conversationId: string): void {
  conversationGenerations.set(
    conversationId,
    getConversationGeneration(conversationId) + 1,
  );
}

function isLifecycleCurrent(gen: number): boolean {
  return gen === lifecycleGeneration;
}

function parseRetryAfterMs(headerValue: string | null): number {
  if (headerValue === null) {
    return DEFAULT_RATE_LIMIT_MS;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return DEFAULT_RATE_LIMIT_MS;
  }
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.round(seconds * 1000), MAX_RATE_LIMIT_MS);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = Math.max(0, dateMs - Date.now());
    return Math.min(delta, MAX_RATE_LIMIT_MS);
  }
  return DEFAULT_RATE_LIMIT_MS;
}

function isSuppressed(key: string): boolean {
  const until = retryAfterUntil.get(key);
  if (until === undefined) {
    return false;
  }
  if (Date.now() >= until) {
    retryAfterUntil.delete(key);
    return false;
  }
  return true;
}

function recordSuppression(
  key: string,
  headerValue: string | null,
  gen: number,
): void {
  if (!isLifecycleCurrent(gen)) {
    return;
  }
  const delayMs = parseRetryAfterMs(headerValue);
  retryAfterUntil.set(key, Date.now() + delayMs);
}

/**
 * Runs tasks strictly sequentially per conversationId. Captures `gen` at
 * enqueue time so tasks queued before `resetDmServiceState()` never execute
 * against a newer session.
 */
function runSerialized<T>(
  conversationId: string,
  gen: number,
  task: () => Promise<T>,
): Promise<T | undefined> {
  const prior = conversationQueues.get(conversationId) ?? Promise.resolve();
  const next = prior.then(() => {
    if (!isLifecycleCurrent(gen)) {
      return undefined;
    }
    return task();
  });
  const tracked = next
    .catch(() => undefined)
    .finally(() => {
      if (conversationQueues.get(conversationId) === tracked) {
        conversationQueues.delete(conversationId);
      }
    });
  conversationQueues.set(conversationId, tracked);
  return next;
}

function parsePublicKeyResponse(data: unknown): KeyBundleEntry | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return null;
  }
  const r = data as Record<string, unknown>;
  const publicKey = r.public_key;
  const keyVersion = r.key_version;
  if (typeof publicKey !== 'string' || publicKey.length === 0) {
    return null;
  }
  if (
    typeof keyVersion !== 'number' ||
    !Number.isSafeInteger(keyVersion) ||
    keyVersion < 1
  ) {
    return null;
  }
  return { publicKey, keyVersion };
}

async function fetchPublicKeys(
  api: ConcordApi,
  participantIds: string[],
  gen: number,
  guard: E2EEChannelOperationGuard,
): Promise<{
  publicKeys: Map<string, string>;
  wrappedKeyVersions: Record<string, number>;
}> {
  const uniqueIds = [...new Set(participantIds.filter(Boolean))];
  if (uniqueIds.length === 0) {
    throw new Error('Cannot initialize keys without participants');
  }
  const publicKeys = new Map<string, string>();
  const wrappedKeyVersions: Record<string, number> = {};
  for (const userId of uniqueIds) {
    if (!isLifecycleCurrent(gen)) {
      throw new Error('DM session reset');
    }
    guard.assertCurrent();
    if (isSuppressed(`pubkey:${userId}`)) {
      throw new ApiError(429, 'PUBLIC_KEY_RATE_LIMITED');
    }
    const res = await api.e2eeRawRequest(
      'GET',
      `/users/${encodeURIComponent(userId)}/public-key`,
    );
    if (!isLifecycleCurrent(gen)) {
      throw new Error('DM session reset');
    }
    guard.assertCurrent();
    if (!res.ok) {
      if (res.status === 429) {
        recordSuppression(`pubkey:${userId}`, res.retryAfter, gen);
      }
      throw new ApiError(res.status, 'PUBLIC_KEY_FETCH_FAILED');
    }
    const entry = parsePublicKeyResponse(res.data);
    if (!entry) {
      throw new Error('Invalid public key response');
    }
    publicKeys.set(userId, entry.publicKey);
    wrappedKeyVersions[userId] = entry.keyVersion;
  }
  return { publicKeys, wrappedKeyVersions };
}

async function uploadInitialKeys(
  api: ConcordApi,
  conversationId: string,
  participantIds: string[],
  gen: number,
): Promise<boolean> {
  const guard = e2eeService.createChannelOperationGuard(conversationId);
  const { publicKeys, wrappedKeyVersions } = await fetchPublicKeys(
    api,
    participantIds,
    gen,
    guard,
  );
  if (!isLifecycleCurrent(gen)) {
    return false;
  }
  guard.assertCurrent();
  const wrappedMap = await e2eeService.createChannelKeys(publicKeys);
  if (!isLifecycleCurrent(gen)) {
    return false;
  }
  guard.assertCurrent();
  if (wrappedMap.size !== publicKeys.size) {
    throw new Error('Failed to wrap channel key for all participants');
  }
  const wrappedKeys: Record<string, string> = {};
  for (const [uid, blob] of wrappedMap) {
    wrappedKeys[uid] = blob;
  }
  const res = await api.e2eeRawRequest(
    'POST',
    `/e2ee/keys/${encodeURIComponent(conversationId)}`,
    {
      wrapped_keys: wrappedKeys,
      key_version: 1,
      wrapped_key_versions: wrappedKeyVersions,
    },
  );
  if (!isLifecycleCurrent(gen)) {
    return false;
  }
  guard.assertCurrent();
  if (res.status === 429) {
    recordSuppression(`init:${conversationId}`, res.retryAfter, gen);
    return false;
  }
  if (res.ok || res.status === 409) {
    e2eeService.invalidateChannelKey(conversationId);
    return true;
  }
  throw new ApiError(res.status, 'KEY_INIT_FAILED');
}

const MAX_HYDRATE_ATTEMPTS = 2;

type ConversationSnapshotReader = {
  listDmConversationSnapshot?: (signal: AbortSignal) => Promise<{
    conversations: DMConversation[];
    serverOrdered: boolean;
  }>;
  listDmConversations: (signal: AbortSignal) => Promise<DMConversation[]>;
};

async function readConversationSnapshot(
  api: ConcordApi,
  signal: AbortSignal,
): Promise<{ conversations: DMConversation[]; serverOrdered: boolean }> {
  const reader = api as unknown as ConversationSnapshotReader;
  if (typeof reader.listDmConversationSnapshot === 'function') {
    // The signal isolates store reads from an older projection started outside
    // this service, whose removal and mutation baseline we cannot recover.
    return reader.listDmConversationSnapshot(signal);
  }
  return {
    conversations: await reader.listDmConversations(signal),
    serverOrdered: false,
  };
}

async function loadConversations(
  api: ConcordApi,
  collectionGeneration: number,
  signal: AbortSignal,
  defer: boolean,
): Promise<DMConversation[]> {
  const current = () =>
    !signal.aborted && api.collectionGeneration === collectionGeneration;
  const startConvGens = new Map(conversationGenerations);
  for (let attempt = 0; attempt < MAX_HYDRATE_ATTEMPTS; attempt += 1) {
    if (!current()) return [];
    const startMutationVersion = useDMStore.getState().mutationVersion;
    // Capture removals before yielding to a scheduled activity batch.
    if (defer && attempt === 0) {
      await Promise.resolve();
      if (!current()) return [];
    }
    const snapshot = await readConversationSnapshot(api, signal);
    if (!current()) return [];
    const surviving = snapshot.conversations.filter(
      conv =>
        getConversationGeneration(conv.id) ===
        (startConvGens.get(conv.id) ?? 0),
    );
    if (useDMStore.getState().mutationVersion === startMutationVersion) {
      useDMStore.getState().setConversations(surviving, {
        preserveServerOrder: snapshot.serverOrdered,
      });
      return surviving;
    }
  }
  return useDMStore.getState().conversations;
}

/** All callers share the initial removal baseline, retry and publication. */
function startConversationHydration(
  api: ConcordApi,
  defer: boolean,
): Promise<DMConversation[]> {
  const { collectionGeneration } = api;
  const pending = conversationHydrations.get(api);
  if (pending && pending.collectionGeneration === collectionGeneration) {
    return pending.task;
  }
  const signal = hydrationScope.signal;
  const read = loadConversations(api, collectionGeneration, signal, defer);
  const task = read.finally(() => {
    if (conversationHydrations.get(api)?.task === task) {
      conversationHydrations.delete(api);
    }
  });
  conversationHydrations.set(api, { collectionGeneration, task });
  return task;
}

export function hydrateConversations(
  api: ConcordApi,
): Promise<DMConversation[]> {
  return startConversationHydration(api, false);
}

/** Batch activity from the same tick before starting a new traversal. */
export function scheduleConversationHydration(
  api: ConcordApi,
): Promise<DMConversation[]> {
  return startConversationHydration(api, true);
}

/**
 * Serialized single-conversation refresh used by `dm_participant_added` so
 * any immediately following `key_revocation` rotation sees the new member.
 */
export async function refreshConversation(
  api: ConcordApi,
  conversationId: string,
): Promise<DMConversation | undefined> {
  const gen = lifecycleGeneration;
  const convGen = getConversationGeneration(conversationId);
  return runSerialized(conversationId, gen, async () => {
    for (let attempt = 0; attempt < MAX_HYDRATE_ATTEMPTS; attempt += 1) {
      const startMutationVersion = useDMStore.getState().mutationVersion;
      const conv = await api.getDmConversation(conversationId);
      if (
        !isLifecycleCurrent(gen) ||
        getConversationGeneration(conversationId) !== convGen
      ) {
        return undefined;
      }
      if (useDMStore.getState().mutationVersion === startMutationVersion) {
        useDMStore.getState().upsertConversation(conv);
        return conv;
      }
    }
    return useDMStore
      .getState()
      .conversations.find(c => c.id === conversationId);
  });
}

export async function ensureDmKey(
  api: ConcordApi,
  conversationId: string,
  participantIds: string[],
): Promise<void> {
  const gen = lifecycleGeneration;
  await runSerialized(conversationId, gen, async () => {
    if (isSuppressed(`init:${conversationId}`)) {
      return;
    }
    try {
      await e2eeService.getChannelKeyMaterial(conversationId);
      return;
    } catch (err) {
      if (!isPendingKeyError(err)) {
        throw err;
      }
    }
    if (!isLifecycleCurrent(gen)) {
      return;
    }
    await uploadInitialKeys(api, conversationId, participantIds, gen);
  });
}

/**
 * Ensures the Notes-to-Self personal thread has an E2EE key.
 * Personal threads return NO_KEY_YET without pending: true until initialized.
 */
export async function ensurePersonalThreadKey(
  api: ConcordApi,
  conversationId: string,
): Promise<void> {
  const gen = lifecycleGeneration;
  await runSerialized(conversationId, gen, async () => {
    if (isSuppressed(`init:${conversationId}`)) {
      return;
    }
    try {
      await e2eeService.getChannelKeyMaterial(conversationId);
      return;
    } catch (err) {
      const isNoKeyYet =
        err instanceof E2EEKeyUnavailableError && err.code === 'NO_KEY_YET';
      if (!isNoKeyYet) {
        throw err;
      }
    }
    if (!isLifecycleCurrent(gen)) {
      return;
    }
    await uploadInitialKeys(api, conversationId, [api.userId], gen);
  });
}

export async function openDm(
  api: ConcordApi,
  userId: string,
): Promise<DMConversation> {
  const gen = lifecycleGeneration;
  const conversation = await api.openDmConversation(userId);
  if (!isLifecycleCurrent(gen)) {
    return conversation;
  }
  useDMStore.getState().upsertConversation(conversation);
  const participantIds = conversation.participants.map(p => p.userId);
  await ensureDmKey(api, conversation.id, participantIds).catch(() => {});
  return conversation;
}

export async function openPersonalThread(
  api: ConcordApi,
): Promise<DMConversation> {
  const gen = lifecycleGeneration;
  const conversation = await api.openPersonalThread();
  if (!isLifecycleCurrent(gen)) {
    return conversation;
  }
  useDMStore.getState().upsertConversation(conversation);
  await ensurePersonalThreadKey(api, conversation.id).catch(() => {});
  return conversation;
}

export async function createGroupDm(
  api: ConcordApi,
  userIds: string[],
  name?: string,
): Promise<DMConversation> {
  const gen = lifecycleGeneration;
  const conversation = await api.createGroupDm(userIds, name);
  if (!isLifecycleCurrent(gen)) {
    return conversation;
  }
  useDMStore.getState().upsertConversation(conversation);
  const participantIds = conversation.participants.map(p => p.userId);
  await ensureDmKey(api, conversation.id, participantIds).catch(() => {});
  return conversation;
}

export async function addGroupMember(
  api: ConcordApi,
  conversationId: string,
  userId: string,
): Promise<DMConversation | undefined> {
  const gen = lifecycleGeneration;
  return runSerialized(conversationId, gen, async () => {
    const conversation = await api.addGroupMember(conversationId, userId);
    if (!isLifecycleCurrent(gen)) {
      return undefined;
    }
    useDMStore.getState().upsertConversation(conversation);
    const participantIds = conversation.participants.map(p => p.userId);
    // Rotation guard survives invalidateChannelKey from concurrent key_revocation WS frames.
    const guard = e2eeService.createChannelRotationGuard(conversationId);
    const res = await e2eeService.rotateDMKey(
      conversationId,
      participantIds,
      guard,
    );
    if (!res.ok) {
      throw new ApiError(res.status, 'KEY_ROTATION_FAILED');
    }
    return conversation;
  });
}

async function readPreDepartureKeyVersion(
  conversationId: string,
): Promise<number | undefined> {
  try {
    const material = await e2eeService.getChannelKeyMaterial(conversationId);
    return material.keyVersion;
  } catch {
    return undefined;
  }
}

export async function removeGroupMember(
  api: ConcordApi,
  conversationId: string,
  targetUserId: string,
): Promise<void> {
  const gen = lifecycleGeneration;
  await runSerialized(conversationId, gen, async () => {
    // Capture current epoch before DELETE because the server writes the departure fence atomically.
    const currentVersion = await readPreDepartureKeyVersion(conversationId);
    if (!isLifecycleCurrent(gen)) {
      return;
    }
    await api.removeGroupMember(conversationId, targetUserId);
    if (!isLifecycleCurrent(gen)) {
      return;
    }
    const existing = useDMStore
      .getState()
      .conversations.find(c => c.id === conversationId);
    const remaining = (existing?.participants ?? []).filter(
      p => p.userId !== targetUserId,
    );
    if (existing) {
      useDMStore
        .getState()
        .updateConversation(conversationId, { participants: remaining });
    }
    e2eeService.invalidateChannelKey(conversationId);
    dmPreviewCache.forget(conversationId);
    const remainingIds = remaining.map(p => p.userId);
    if (remainingIds.length > 0) {
      const guard = e2eeService.createChannelRotationGuard(conversationId);
      const expectedNext =
        currentVersion !== undefined ? currentVersion + 1 : undefined;
      const res = await e2eeService.rotateDMKey(
        conversationId,
        remainingIds,
        guard,
        expectedNext,
      );
      if (!res.ok) {
        throw new ApiError(res.status, 'KEY_ROTATION_FAILED');
      }
    }
  });
}

/**
 * Self-leave a group DM. Never calls rotateDMKey (server enforces admin-only
 * and participant membership); remaining members rotate on key_revocation.
 */
export async function leaveGroup(
  api: ConcordApi,
  conversationId: string,
): Promise<void> {
  const gen = lifecycleGeneration;
  await runSerialized(conversationId, gen, async () => {
    await api.removeGroupMember(conversationId, api.userId);
    if (!isLifecycleCurrent(gen)) {
      return;
    }
    markConversationRemoved(conversationId);
    e2eeService.revokeChannelAccess(conversationId);
    dmPreviewCache.forget(conversationId);
    useDMStore.getState().purgeConversation(conversationId);
  });
}

export async function renameGroup(
  api: ConcordApi,
  conversationId: string,
  name: string | null,
): Promise<void> {
  const gen = lifecycleGeneration;
  await runSerialized(conversationId, gen, async () => {
    await api.updateGroupDm(conversationId, name);
    if (!isLifecycleCurrent(gen)) {
      return;
    }
    // Control-plane emits no WS event on rename, so update locally on 200.
    const normalized = name === null ? null : name.trim().slice(0, 100) || null;
    useDMStore.getState().updateConversation(conversationId, {
      name: normalized,
    });
  });
}

export async function updateMemberRole(
  api: ConcordApi,
  conversationId: string,
  userId: string,
  role: 'admin' | 'member',
): Promise<void> {
  const gen = lifecycleGeneration;
  await runSerialized(conversationId, gen, async () => {
    await api.updateGroupMemberRole(conversationId, userId, role);
    if (!isLifecycleCurrent(gen)) {
      return;
    }
    const existing = useDMStore
      .getState()
      .conversations.find(c => c.id === conversationId);
    if (!existing) {
      return;
    }
    const participants = existing.participants.map(p =>
      p.userId === userId ? { ...p, role } : p,
    );
    useDMStore.getState().updateConversation(conversationId, { participants });
  });
}

export async function deleteGroup(
  api: ConcordApi,
  conversationId: string,
): Promise<void> {
  const gen = lifecycleGeneration;
  await runSerialized(conversationId, gen, async () => {
    await api.deleteGroupDm(conversationId);
    if (!isLifecycleCurrent(gen)) {
      return;
    }
    markConversationRemoved(conversationId);
    e2eeService.revokeChannelAccess(conversationId);
    dmPreviewCache.forget(conversationId);
    useDMStore.getState().purgeConversation(conversationId);
  });
}

/**
 * Optimistically hides a conversation (non-terminal: invalidates cached key,
 * never revokes channel access). Refetches list if the server call fails.
 */
export async function hideConversation(
  api: ConcordApi,
  conversationId: string,
): Promise<void> {
  const gen = lifecycleGeneration;
  await runSerialized(conversationId, gen, async () => {
    e2eeService.invalidateChannelKey(conversationId);
    dmPreviewCache.forget(conversationId);
    useDMStore.getState().hideConversation(conversationId);
    try {
      await api.hideDmConversation(conversationId);
    } catch (err) {
      if (isLifecycleCurrent(gen)) {
        await hydrateConversations(api).catch(() => {});
      }
      throw err;
    }
  });
}

export async function handleKeyRevocationRotation(
  api: ConcordApi,
  conversationId: string,
  revokedEpoch?: number,
  newEpoch?: number,
): Promise<void> {
  const gen = lifecycleGeneration;
  await runSerialized(conversationId, gen, async () => {
    const conv = useDMStore
      .getState()
      .conversations.find(c => c.id === conversationId);
    if (!conv || !isLifecycleCurrent(gen)) {
      return;
    }
    const participantIds = conv.participants.map(p => p.userId);
    if (participantIds.length === 0) {
      return;
    }
    const guard = e2eeService.createChannelRotationGuard(conversationId);
    if (
      typeof newEpoch === 'number' &&
      Number.isSafeInteger(newEpoch) &&
      newEpoch >= 2
    ) {
      await e2eeService.claimDMSuccessorEpoch(
        conversationId,
        participantIds,
        newEpoch,
        guard,
      );
      return;
    }
    const expectedNext =
      typeof revokedEpoch === 'number' &&
      Number.isSafeInteger(revokedEpoch) &&
      revokedEpoch >= 1
        ? revokedEpoch + 1
        : undefined;
    await e2eeService.rotateDMKey(
      conversationId,
      participantIds,
      guard,
      expectedNext,
    );
  });
}
