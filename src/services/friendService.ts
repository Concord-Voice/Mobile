/**
 * Friends & user search orchestration service backed by verified REST routes.
 *
 * Contract notes:
 * - No DELETE /friends/request/:id route exists (outgoing requests are read-only).
 * - No GET /friends/blocked or unblock route exists (blocks are tracked in-session).
 */
import type { ConcordApi, UserSearchHit } from '../core/ConcordApi';
import { useFriendStore } from '../stores/friendStore';

let friendLifecycleGeneration = 0;

export function resetFriendServiceState(): void {
  friendLifecycleGeneration += 1;
}

function isLifecycleCurrent(gen: number): boolean {
  return gen === friendLifecycleGeneration;
}

const MAX_HYDRATE_ATTEMPTS = 2;

export async function hydrateFriends(api: ConcordApi): Promise<void> {
  const gen = friendLifecycleGeneration;
  for (let attempt = 0; attempt < MAX_HYDRATE_ATTEMPTS; attempt += 1) {
    const startMutationVersion = useFriendStore.getState().mutationVersion;
    const [friends, requests] = await Promise.all([
      api.listFriends(),
      api.listFriendRequests(),
    ]);
    const store = useFriendStore.getState();
    if (!isLifecycleCurrent(gen)) {
      return;
    }
    if (store.mutationVersion === startMutationVersion) {
      store.setFriends(friends);
      store.setIncomingRequests(requests.incoming);
      store.setOutgoingRequests(requests.outgoing);
      return;
    }
  }
}

export function searchUsers(
  api: ConcordApi,
  query: string,
): Promise<UserSearchHit[]> {
  return api.searchUsers(query);
}

export async function sendFriendRequest(
  api: ConcordApi,
  target: { username: string } | { userId: string },
): Promise<{ status: string }> {
  const gen = friendLifecycleGeneration;
  const res = await api.sendFriendRequest(target);
  if (!isLifecycleCurrent(gen)) {
    return { status: res.status };
  }
  if (res.status === 'accepted') {
    await hydrateFriends(api).catch(() => {});
    return { status: res.status };
  }
  if (res.id) {
    const toUsername =
      'username' in target ? target.username.trim() : undefined;
    const toUserId = 'userId' in target ? target.userId : undefined;
    const alreadyFriend = useFriendStore.getState().friends.some(f => {
      if (toUserId !== undefined && f.userId === toUserId) {
        return true;
      }
      return (
        toUsername !== undefined &&
        f.username.toLowerCase() === toUsername.toLowerCase()
      );
    });
    if (!alreadyFriend) {
      useFriendStore.getState().addOutgoingRequest({
        id: res.id,
        fromUserId: api.userId,
        fromUsername: '',
        toUserId,
        toUsername,
        createdAt: res.createdAt,
      });
    }
  }
  return { status: res.status };
}

export async function acceptFriendRequest(
  api: ConcordApi,
  requestId: string,
): Promise<void> {
  const gen = friendLifecycleGeneration;
  await api.respondFriendRequest(requestId, 'accept');
  if (!isLifecycleCurrent(gen)) {
    return;
  }
  useFriendStore.getState().removeIncomingRequest(requestId);
  await hydrateFriends(api).catch(() => {});
}

export async function declineFriendRequest(
  api: ConcordApi,
  requestId: string,
): Promise<void> {
  const gen = friendLifecycleGeneration;
  await api.respondFriendRequest(requestId, 'decline');
  if (!isLifecycleCurrent(gen)) {
    return;
  }
  useFriendStore.getState().removeIncomingRequest(requestId);
}

export async function removeFriend(
  api: ConcordApi,
  userId: string,
): Promise<void> {
  const gen = friendLifecycleGeneration;
  await api.removeFriend(userId);
  if (!isLifecycleCurrent(gen)) {
    return;
  }
  useFriendStore.getState().removeFriend(userId);
}

export async function blockUser(
  api: ConcordApi,
  userId: string,
): Promise<void> {
  const gen = friendLifecycleGeneration;
  await api.blockUser(userId);
  if (!isLifecycleCurrent(gen)) {
    return;
  }
  useFriendStore.getState().blockUser(userId);
}
