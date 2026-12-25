/**
 * Message sanitizer & Layer 3 link preview evaluator.
 *
 * Embed suppression follows a three-layer trust model with a one-way ratchet:
 *
 * LAYER 1 — SERVER POLICY (highest trust, only entity that can ALLOW embeds):
 *   The server stamps `embeds_suppressed` on every message at send time based
 *   on its `allow_embedded_content` setting.
 *
 * LAYER 2 — MODERATOR (one-way ratchet: suppress only, never un-suppress):
 *   Users with PermManageAllMessages can flip a message's flag from false -> true.
 *   Once suppressed, it stays suppressed — moderators and clients cannot flip true -> false.
 *
 * LAYER 3 — CLIENT USER PREFERENCE (evaluated non-lossily at render time):
 *   User 4-state policy (`deny_all`, `allow_exceptions`, `deny_exceptions`, `allow_all`),
 *   domain lists, and per-message on-demand preview state are evaluated at render time
 *   without mutating `message.embeds_suppressed`. That preserves Layer 1/2 suppression
 *   as an unbreakable ratchet while allowing live policy changes and on-demand previews.
 */

import { evaluateLinkPreviewPolicy, type LinkPreviewPolicy } from './linkPreview';
import type { Message, MessageWithStatus } from '../types/chat';

/**
 * Enforce the Layer 1/2 one-way ratchet at the store boundary.
 * Once `existing?.embeds_suppressed === true`, `embeds_suppressed` stays `true`
 * regardless of what a subsequent update or REST snapshot carries.
 * Never reads local user preferences.
 */
export function applyEmbedSuppressionRatchet<T extends Message>(
  incoming: T,
  existing?: Pick<Message, 'embeds_suppressed'>
): T {
  if (existing?.embeds_suppressed === true && incoming.embeds_suppressed !== true) {
    return { ...incoming, embeds_suppressed: true };
  }
  return incoming;
}

export type MessageLinkPreviewState =
  | { readonly kind: 'suppressed' }
  | { readonly kind: 'auto' }
  | { readonly kind: 'on-demand-loaded' }
  | { readonly kind: 'prompt' };

export function evaluateMessageLinkPreview(args: {
  readonly message: Pick<
    MessageWithStatus,
    'pendingKeys' | 'decryptFailed' | 'embeds_suppressed' | 'status'
  >;
  readonly hostname: string;
  readonly policy: LinkPreviewPolicy;
  readonly isOnDemandUnlocked: boolean;
}): MessageLinkPreviewState {
  if (
    args.message.pendingKeys ||
    args.message.decryptFailed ||
    args.message.embeds_suppressed === true ||
    args.message.status === 'pending' ||
    args.message.status === 'failed'
  ) {
    return { kind: 'suppressed' };
  }
  if (evaluateLinkPreviewPolicy(args.hostname, args.policy) === 'allow') {
    return { kind: 'auto' };
  }
  if (args.isOnDemandUnlocked) {
    return { kind: 'on-demand-loaded' };
  }
  return { kind: 'prompt' };
}
