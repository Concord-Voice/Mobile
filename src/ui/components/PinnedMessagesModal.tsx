/**
 * Modal listing decrypted pinned messages for a conversation, with loading,
 * error + Retry, empty state, and per-item Unpin action.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { ChatLine } from '../../state/conversation';
import { describeError } from '../../state/session';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from '../theme';
import { EmptyState } from './EmptyState';
import { SkeletonList } from './SkeletonList';

export interface PinnedMessagesModalProps {
  visible: boolean;
  loadPins: () => Promise<ChatLine[]>;
  onUnpin: (messageId: string) => Promise<void>;
  onClose: () => void;
}

export function PinnedMessagesModal({
  visible,
  loadPins,
  onUnpin,
  onClose,
}: Readonly<PinnedMessagesModalProps>) {
  const theme = useTheme();
  const [pins, setPins] = useState<ChatLine[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const genRef = useRef(0);
  const loadPinsRef = useRef(loadPins);
  loadPinsRef.current = loadPins;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(() => {
    const gen = ++genRef.current;
    setLoading(true);
    setError(null);
    const execute = async () => {
      try {
        const items = await loadPinsRef.current();
        if (mountedRef.current && genRef.current === gen) {
          setPins(items);
        }
      } catch (err) {
        if (mountedRef.current && genRef.current === gen) {
          setError(describeError(err));
        }
      } finally {
        if (mountedRef.current && genRef.current === gen) {
          setLoading(false);
        }
      }
    };
    execute().catch(() => {});
  }, []);

  useEffect(() => {
    if (visible) {
      refresh();
    } else {
      genRef.current += 1;
      setPins([]);
      setError(null);
      setLoading(false);
      setBusyId(null);
    }
  }, [visible, refresh]);

  const handleUnpin = (messageId: string) => {
    if (busyId !== null) return;
    setBusyId(messageId);
    setError(null);
    const execute = async () => {
      try {
        await onUnpin(messageId);
        if (mountedRef.current) {
          setPins(prev => prev.filter(p => p.id !== messageId));
        }
      } catch (err) {
        if (mountedRef.current) {
          setError(describeError(err));
        }
      } finally {
        if (mountedRef.current) {
          setBusyId(null);
        }
      }
    };
    execute().catch(() => {});
  };

  const renderBody = () => {
    if (loading && pins.length === 0) {
      return <SkeletonList rows={3} />;
    }
    if (error && pins.length === 0) {
      return (
        <View style={styles.errorWrap}>
          <EmptyState title="Couldn't load pins" body={error} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry loading pins"
            style={[styles.retryBtn, { backgroundColor: theme.accent }]}
            onPress={refresh}
          >
            <Text style={[bodyFontStyle(14, true), { color: theme.onAccent }]}>
              Retry
            </Text>
          </Pressable>
        </View>
      );
    }
    if (pins.length === 0) {
      return (
        <EmptyState
          title="No pinned messages"
          body="Long-press a message to pin it for this conversation."
        />
      );
    }
    return (
      <FlatList
        data={pins}
        keyExtractor={item => item.id}
        contentContainerStyle={styles.listContent}
        renderItem={({ item }) => (
          <View
            style={[
              styles.row,
              { backgroundColor: theme.bgTertiary, borderColor: theme.border },
            ]}
          >
            <View style={styles.rowBody}>
              <Text style={[bodyFontStyle(13, true), { color: theme.accent }]}>
                {item.sender || 'Unknown'}
              </Text>
              <Text style={[bodyFontStyle(14), { color: theme.text }]}>
                {item.text || '(Attachment or GIF)'}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Unpin message from ${item.sender || 'Unknown'}`}
              disabled={busyId !== null}
              style={[styles.unpinBtn, { borderColor: theme.border }]}
              onPress={() => handleUnpin(item.id)}
            >
              <Text style={[bodyFontStyle(12, true), { color: theme.textMuted }]}>
                Unpin
              </Text>
            </Pressable>
          </View>
        )}
      />
    );
  };

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text style={[displayFontStyle(18), { color: theme.text }]}>
              Pinned messages
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close pinned messages"
              onPress={onClose}
              style={styles.closeBtn}
            >
              <Text style={[bodyFontStyle(15), { color: theme.linkColor }]}>
                Done
              </Text>
            </Pressable>
          </View>
          {error && pins.length > 0 ? (
            <Text
              accessibilityRole="alert"
              style={[bodyFontStyle(13), styles.inlineError, { color: theme.danger }]}
            >
              {error}
            </Text>
          ) : null}
          {renderBody()}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  sheet: {
    maxHeight: '72%',
    minHeight: 260,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    borderWidth: 1,
    paddingBottom: spacing.lg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
  },
  closeBtn: { paddingVertical: 4, paddingHorizontal: 8 },
  listContent: { padding: spacing.md, gap: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 12,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  rowBody: { flex: 1, gap: 4 },
  unpinBtn: {
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  errorWrap: { alignItems: 'center', padding: spacing.md, gap: 8 },
  retryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radii.md,
  },
  inlineError: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
});
