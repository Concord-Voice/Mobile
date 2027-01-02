/**
 * Long-press action sheet for a chat message (Reply, React, Pin/Unpin, Edit,
 * Delete, Block user). Automatically hides when the app is locked.
 */
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ChatLine } from '../../state/conversation';
import { bodyFontStyle, radii, spacing, useTheme } from '../theme';

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🎉'] as const;

export interface MessageActionSheetProps {
  visible: boolean;
  message: ChatLine | null;
  isMine: boolean;
  onClose: () => void;
  onReply: (message: ChatLine) => void;
  onReact: (message: ChatLine, emoji: string) => void;
  onOpenEmojiPicker: (message: ChatLine) => void;
  onTogglePin: (message: ChatLine) => void;
  onEdit: (message: ChatLine) => void;
  onDelete: (message: ChatLine) => void;
  onBlockUser: (message: ChatLine) => void;
  onReport?: (message: ChatLine) => void;
  onCopy?: (message: ChatLine) => void;
}

export function MessageActionSheet({
  visible,
  message,
  isMine,
  onClose,
  onReply,
  onReact,
  onOpenEmojiPicker,
  onTogglePin,
  onEdit,
  onDelete,
  onBlockUser,
  onReport,
  onCopy,
}: Readonly<MessageActionSheetProps>) {
  const theme = useTheme();
  if (!visible || !message) return null;

  const pinLabel = message.pinnedAt ? 'Unpin message' : 'Pin message';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dismiss message actions"
        style={styles.backdrop}
        onPress={onClose}
      >
        <Pressable
          style={[
            styles.sheet,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
          onPress={e => e.stopPropagation()}
        >
          <View style={styles.quickRow}>
            {QUICK_EMOJIS.map(emoji => (
              <Pressable
                key={emoji}
                accessibilityRole="button"
                accessibilityLabel={`React with ${emoji}`}
                style={[styles.emojiBtn, { backgroundColor: theme.bgTertiary }]}
                onPress={() => {
                  onReact(message, emoji);
                  onClose();
                }}
              >
                <Text style={styles.emojiText}>{emoji}</Text>
              </Pressable>
            ))}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="More reactions"
              style={[styles.emojiBtn, { backgroundColor: theme.bgTertiary }]}
              onPress={() => {
                onClose();
                onOpenEmojiPicker(message);
              }}
            >
              <Text style={[bodyFontStyle(16, true), { color: theme.text }]}>
                +
              </Text>
            </Pressable>
          </View>

          <ActionRow
            label="Reply"
            color={theme.text}
            onPress={() => {
              onClose();
              onReply(message);
            }}
          />
          {onCopy && !message.unreadable && message.text.trim().length > 0 ? (
            <ActionRow
              label="Copy text"
              color={theme.text}
              onPress={() => {
                onClose();
                onCopy(message);
              }}
            />
          ) : null}
          <ActionRow
            label={pinLabel}
            color={theme.text}
            onPress={() => {
              onClose();
              onTogglePin(message);
            }}
          />
          {isMine && !message.unreadable ? (
            <ActionRow
              label="Edit message"
              color={theme.text}
              onPress={() => {
                onClose();
                onEdit(message);
              }}
            />
          ) : null}
          {isMine ? (
            <ActionRow
              label="Delete message"
              color={theme.danger}
              onPress={() => {
                onClose();
                onDelete(message);
              }}
            />
          ) : (
            <>
              {onReport ? (
                <ActionRow
                  label="Report message"
                  color={theme.danger}
                  onPress={() => {
                    onClose();
                    onReport(message);
                  }}
                />
              ) : null}
              <ActionRow
                label="Block user"
                color={theme.danger}
                onPress={() => {
                  onClose();
                  onBlockUser(message);
                }}
              />
            </>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            style={[styles.cancelBtn, { borderTopColor: theme.border }]}
            onPress={onClose}
          >
            <Text style={[bodyFontStyle(15), { color: theme.textMuted }]}>
              Cancel
            </Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function ActionRow({
  label,
  color,
  onPress,
}: Readonly<{ label: string; color: string; onPress: () => void }>) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.actionRow}
      onPress={onPress}
    >
      <Text style={[bodyFontStyle(15), { color }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.45)',
    padding: spacing.md,
  },
  sheet: {
    borderRadius: radii.lg,
    borderWidth: 1,
    paddingTop: spacing.md,
    overflow: 'hidden',
  },
  quickRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    gap: 6,
  },
  emojiBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emojiText: { fontSize: 19 },
  actionRow: {
    paddingHorizontal: spacing.lg,
    paddingVertical: 14,
  },
  cancelBtn: {
    borderTopWidth: 1,
    alignItems: 'center',
    paddingVertical: 14,
  },
});
