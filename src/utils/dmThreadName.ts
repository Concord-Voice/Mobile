/**
 * Display name helper for DM conversation headers and voice surfaces.
 * Ported from Desktop desktop/src/renderer/utils/messaging/dmThreadName.ts.
 */
export interface ThreadNameSource {
  isPersonal: boolean;
  isGroup: boolean;
  name: string | null;
  participants: Array<{
    userId: string;
    username: string;
    displayName?: string;
  }>;
}

export function getThreadName(
  conv: ThreadNameSource | undefined,
  currentUserId: string,
): string {
  if (!conv) {
    return 'Conversation';
  }
  if (conv.isPersonal) {
    return 'Personal Thread';
  }
  if (conv.isGroup) {
    return (
      conv.name ||
      conv.participants.map(p => p.displayName || p.username).join(', ')
    );
  }
  const other = conv.participants.find(p => p.userId !== currentUserId);
  return other?.displayName || other?.username || 'Unknown';
}
