/**
 * DM peer display helpers.
 * Ported from Desktop desktop/src/renderer/utils/messaging/dm.ts.
 */
export interface PeerInfo {
  userId: string;
  username: string;
  displayName?: string;
}

export function peerName(
  participants: PeerInfo[],
  currentUserId: string,
): string {
  const peer = participants.find(p => p.userId !== currentUserId);
  return peer?.displayName ?? peer?.username ?? 'Unknown';
}
