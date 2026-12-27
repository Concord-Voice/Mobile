/**
 * Chat, message, channel, and expiration types.
 * Ported from Desktop desktop/src/renderer/types/chat.ts.
 */
import type { ServerTag } from './server';

export const MESSAGE_STORAGE_CAPACITY_ERROR =
  'The server has reached its message storage limit.';

export interface ExpirationPolicy {
  window_seconds: number | null;
  include_pinned?: boolean;
  updated_at?: string;
  updated_by?: string;
}

export type ChatContextType = 'channel' | 'dm' | 'voice';

export interface ChatContext {
  type: ChatContextType;
  id: string;
  serverId?: string;
}

export type CallEventStatus =
  'completed' | 'missed' | 'declined' | 'canceled' | 'failed';

export interface ExpirationEventMessagePayload {
  kind: 'set' | 'changed' | 'cleared';
  actor_user_id: string;
  window_seconds: number | null;
  previous_window_seconds?: number | null;
  include_pinned?: boolean;
  previous_include_pinned?: boolean;
  changed_at: string;
}

export interface CallEventPayload {
  ring_id?: string;
  caller_user_id?: string;
  participant_user_ids?: string[];
  started_at: string;
  ended_at?: string;
  status: CallEventStatus;
  duration_seconds: number;
}

export interface AttachmentSummary {
  id: string;
  file_type: 'photo' | 'animated' | 'video' | 'audio' | 'file';
  mime_type: string;
  file_size: number;
  width?: number;
  height?: number;
}

export interface Message {
  id: string;
  channel_id: string;
  user_id: string;
  content: string;
  key_version?: number;
  gif_slug?: string;
  edited_at?: string;
  reply_to_id?: string;
  pinned_at?: string;
  pinned_by?: string;
  attachments?: AttachmentSummary[];
  type?: string;
  call_event_payload?: CallEventPayload;
  expiration_event_payload?: ExpirationEventMessagePayload;
  embeds_suppressed?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ReactionUser {
  user_id: string;
  username: string;
  display_name?: string;
}

/** Optional server metadata for a custom reaction symbol. */
export interface CustomEmojiReaction {
  readonly id?: string;
  readonly name?: string;
  readonly is_animated?: boolean;
  readonly server_id?: string;
  readonly url?: string;
}

export interface ReactionSummary {
  emoji: string;
  count: number;
  /** Legacy servers can include identities; negotiated summaries intentionally omit them. */
  users?: ReactionUser[];
  me: boolean;
  custom_emoji?: CustomEmojiReaction;
}

export interface RepliedToMessage {
  id: string;
  user_id: string;
  username: string;
  display_name?: string;
  content: string;
  key_version?: number;
}

export interface MessageWithUser extends Message {
  username: string;
  display_name?: string;
  avatar_url?: string;
  server_tag?: ServerTag | null;
  reactions?: ReactionSummary[];
  replied_to?: RepliedToMessage;
}

export interface MessageWithStatus extends MessageWithUser {
  status?: 'pending' | 'sent' | 'delivered' | 'failed';
  clientMessageId?: string;
  error?: string;
  decryptFailed?: boolean;
  pendingKeys?: boolean;
}

export interface Channel {
  id: string;
  server_id: string;
  name: string;
  description?: string;
  type: 'text' | 'voice' | 'bulletin';
  is_nsfw?: boolean;
  emoji?: string;
  audio_quality_tier?: string | null;
  group_id?: string | null;
  linked_voice_channel_id?: string | null;
  sync_permissions?: boolean;
  position: number;
  created_at: string;
  updated_at: string;
  expirationPolicy?: ExpirationPolicy;
}

export interface ChannelGroup {
  id: string;
  server_id: string;
  name: string;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface UpdateMessageRequest {
  content: string;
}

export interface GetMessagesResponse {
  messages: MessageWithUser[];
  count: number;
}
