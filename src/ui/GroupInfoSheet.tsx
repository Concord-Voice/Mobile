/**
 * Group DM management sheet: rename, add/remove members, roles, leave, delete.
 */
import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { UserSearchHit } from '../core/ConcordApi';
import { recordUserActivity } from '../security/appLockController';
import {
  addGroupMember,
  deleteGroup,
  leaveGroup,
  removeGroupMember,
  renameGroup,
  updateMemberRole,
} from '../services/dmService';
import { searchUsers } from '../services/friendService';
import { describeError, useSession } from '../state/session';
import type { DMConversation, DMParticipant } from '../stores/dmStore';
import { useContentReportStore } from '../stores/contentReportStore';
import { useFriendStore } from '../stores/friendStore';
import { useSecurityStore } from '../stores/securityStore';
import { Avatar } from './components/Avatar';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from './theme';

const SEARCH_DEBOUNCE_MS = 200;

export interface GroupInfoSheetProps {
  visible: boolean;
  conversation: DMConversation | null;
  onClose: () => void;
  onLeftOrDeleted: () => void;
}

function computeIsAdmin(
  conversation: DMConversation | null,
  selfId: string | null,
): boolean {
  if (!conversation || !selfId) {
    return false;
  }
  const me = conversation.participants.find(p => p.userId === selfId);
  if (me?.role !== undefined) {
    return me.role === 'admin';
  }
  return conversation.createdBy === selfId;
}

function GroupMemberRow({
  item,
  isSelfAdmin,
  isSelf,
  busy,
  serverBase,
  onToggleRole,
  onKick,
}: Readonly<{
  item: DMParticipant;
  isSelfAdmin: boolean;
  isSelf: boolean;
  busy: boolean;
  serverBase?: string;
  onToggleRole: (member: DMParticipant, nextRole: 'admin' | 'member') => void;
  onKick: (member: DMParticipant) => void;
}>) {
  const theme = useTheme();
  const isAdmin = item.role === 'admin';
  const roleLabel = isAdmin ? 'Admin' : 'Member';
  const toggleLabel = isAdmin
    ? `Demote ${item.username}`
    : `Promote ${item.username}`;
  const toggleText = isAdmin ? 'Demote' : 'Make Admin';
  const nextRole: 'admin' | 'member' = isAdmin ? 'member' : 'admin';

  return (
    <View style={[styles.row, { borderBottomColor: theme.border }]}>
      <Avatar
        name={item.displayName ?? item.username}
        imageUrl={item.avatarUrl}
        colorScheme={item.colorScheme}
        serverBase={serverBase}
        size={34}
      />
      <View style={styles.rowText}>
        <Text
          style={[bodyFontStyle(14, true), { color: theme.text }]}
          numberOfLines={1}
        >
          {item.displayName ?? item.username}
        </Text>
        <Text style={[bodyFontStyle(11), { color: theme.textMuted }]}>
          {roleLabel}
        </Text>
      </View>
      {isSelfAdmin && !isSelf ? (
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={toggleLabel}
            disabled={busy}
            onPress={() => onToggleRole(item, nextRole)}
            style={[styles.pillBtn, { backgroundColor: theme.bgActive }]}
          >
            <Text style={[bodyFontStyle(12), { color: theme.text }]}>
              {toggleText}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove ${item.username}`}
            disabled={busy}
            onPress={() => onKick(item)}
            style={[styles.pillBtn, { backgroundColor: theme.bgTertiary }]}
          >
            <Text style={[bodyFontStyle(12), { color: theme.danger }]}>
              Kick
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

export function GroupInfoSheet({
  visible,
  conversation,
  onClose,
  onLeftOrDeleted,
}: Readonly<GroupInfoSheetProps>) {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const stage = useSession(s => s.stage);
  const contentReportingSupported = useContentReportStore(
    s => s.contentReportingSupported,
  );
  const locked = useSecurityStore(s => s.locked);
  const friends = useFriendStore(s => s.friends);
  const blockedUserIds = useFriendStore(s => s.blockedUserIds);
  const [draftName, setDraftName] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<UserSearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef(conversation?.name ?? '');
  nameRef.current = conversation?.name ?? '';

  const conversationId = conversation?.id ?? null;
  const selfId = stage.kind === 'signed_in' ? stage.userId : null;
  const isSelfAdmin = computeIsAdmin(conversation, selfId);

  // Reset form/busy state only when opening or switching conversation IDs.
  useEffect(() => {
    if (visible && conversationId) {
      setDraftName(nameRef.current);
      setSearchQuery('');
      setSearchHits([]);
      setError(null);
      setBusy(false);
    }
  }, [visible, conversationId]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!visible || !isSelfAdmin || !api || !trimmed) {
      setSearchHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      searchUsers(api, trimmed)
        .then(hits => {
          if (live) {
            setSearchHits(hits);
          }
        })
        .catch(err => {
          if (live) {
            setError(describeError(err));
          }
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, isSelfAdmin, searchQuery, visible]);

  if (!conversation) {
    return null;
  }

  const memberIds = new Set(conversation.participants.map(p => p.userId));
  const addCandidates = searchQuery.trim()
    ? searchHits
        .filter(u => !memberIds.has(u.id) && !blockedUserIds.has(u.id))
        .map(u => ({ id: u.id, username: u.username, displayName: u.displayName }))
    : friends
        .filter(f => !memberIds.has(f.userId) && !blockedUserIds.has(f.userId))
        .map(f => ({
          id: f.userId,
          username: f.username,
          displayName: f.displayName,
        }));

  const runAction = (work: () => Promise<unknown>): void => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    work()
      .catch(err => {
        setError(describeError(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const confirmLeave = () => {
    if (!api) {
      return;
    }
    Alert.alert(
      'Leave Group',
      'You will lose access to this group conversation.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Leave',
          style: 'destructive',
          onPress: () => {
            runAction(async () => {
              await leaveGroup(api, conversation.id);
              onClose();
              onLeftOrDeleted();
            });
          },
        },
      ],
    );
  };

  const confirmDelete = () => {
    if (!api) {
      return;
    }
    Alert.alert(
      'Delete Group',
      'This deletes the group for all members.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            runAction(async () => {
              await deleteGroup(api, conversation.id);
              onClose();
              onLeftOrDeleted();
            });
          },
        },
      ],
    );
  };

  const confirmKick = (member: DMParticipant) => {
    if (!api) {
      return;
    }
    Alert.alert(
      'Remove Member',
      `Remove ${member.displayName ?? member.username} from this group?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            runAction(() => removeGroupMember(api, conversation.id, member.userId));
          },
        },
      ],
    );
  };

  return (
    <Modal
      visible={visible && !locked}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.backdrop}
      >
        <View
          accessibilityLabel="Group info"
          style={[
            styles.sheet,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <View style={styles.header}>
            <Text style={[displayFontStyle(20), { color: theme.text }]}>
              Group Info
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close group info"
              onPress={onClose}
              hitSlop={10}
            >
              <Text style={[bodyFontStyle(15), { color: theme.textSecondary }]}>
                Close
              </Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.scrollBody}>
            {isSelfAdmin ? (
              <View style={styles.renameRow}>
                <TextInput
                  accessibilityLabel="Group name input"
                  placeholder="Group name"
                  placeholderTextColor={theme.textMuted}
                  value={draftName}
                  maxLength={100}
                  onChangeText={text => {
                    recordUserActivity();
                    setDraftName(text);
                  }}
                  style={[
                    styles.input,
                    styles.renameInput,
                    {
                      color: theme.text,
                      backgroundColor: theme.bgTertiary,
                      borderColor: theme.border,
                    },
                  ]}
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={busy || !api}
                  onPress={() =>
                    api &&
                    runAction(() =>
                      renameGroup(api, conversation.id, draftName.trim() || null),
                    )
                  }
                  style={[styles.smallBtn, { backgroundColor: theme.accent }]}
                >
                  <Text style={[bodyFontStyle(13, true), { color: theme.onBrand }]}>
                    Save
                  </Text>
                </Pressable>
              </View>
            ) : (
              <Text style={[bodyFontStyle(17, true), { color: theme.text }]}>
                {conversation.name ?? 'Group Conversation'}
              </Text>
            )}

            {error ? (
              <Text style={[bodyFontStyle(13), { color: theme.danger }]}>
                {error}
              </Text>
            ) : null}

            <Text style={[bodyFontStyle(12, true), { color: theme.textMuted }]}>
              Members ({conversation.participants.length})
            </Text>
            {conversation.participants.map(member => (
              <GroupMemberRow
                key={member.userId}
                item={member}
                isSelfAdmin={isSelfAdmin && Boolean(api)}
                isSelf={member.userId === selfId}
                busy={busy}
                serverBase={api?.apiOrigin}
                onToggleRole={(m, nextRole) => {
                  if (api) {
                    runAction(() =>
                      updateMemberRole(api, conversation.id, m.userId, nextRole),
                    );
                  }
                }}
                onKick={confirmKick}
              />
            ))}

            {isSelfAdmin && api ? (
              <View style={styles.addSection}>
                <TextInput
                  accessibilityLabel="Add member search"
                  placeholder="Add member by username"
                  placeholderTextColor={theme.textMuted}
                  value={searchQuery}
                  onChangeText={text => {
                    recordUserActivity();
                    setSearchQuery(text);
                    setError(null);
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.input,
                    {
                      color: theme.text,
                      backgroundColor: theme.bgTertiary,
                      borderColor: theme.border,
                    },
                  ]}
                />
                {addCandidates.slice(0, 4).map(candidate => (
                  <View key={candidate.id} style={styles.candidateRow}>
                    <Text
                      style={[
                        bodyFontStyle(14),
                        styles.rowText,
                        { color: theme.textSecondary },
                      ]}
                      numberOfLines={1}
                    >
                      {candidate.displayName ?? candidate.username} (@{candidate.username})
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Add ${candidate.username}`}
                      disabled={busy}
                      onPress={() =>
                        runAction(() =>
                          addGroupMember(api, conversation.id, candidate.id),
                        )
                      }
                      style={[styles.pillBtn, { backgroundColor: theme.accent }]}
                    >
                      <Text
                        style={[bodyFontStyle(12, true), { color: theme.onBrand }]}
                      >
                        Add
                      </Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            {contentReportingSupported ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Report conversation"
                disabled={busy}
                onPress={() => {
                  onClose();
                  useContentReportStore.getState().openReport(api, {
                    contextType: 'dm',
                    contextId: conversation.id,
                    label: conversation.name ?? 'Group conversation',
                  });
                }}
                style={[styles.footerBtn, { backgroundColor: theme.bgTertiary }]}
              >
                <Text style={[bodyFontStyle(14, true), { color: theme.danger }]}>
                  Report Group
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={confirmLeave}
              style={[styles.footerBtn, { backgroundColor: theme.bgTertiary }]}
            >
              <Text style={[bodyFontStyle(14, true), { color: theme.danger }]}>
                Leave Group
              </Text>
            </Pressable>
            {isSelfAdmin ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={confirmDelete}
                style={[styles.footerBtn, { backgroundColor: theme.danger }]}
              >
                <Text style={[bodyFontStyle(14, true), styles.deleteBtnText]}>
                  Delete Group
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  sheet: {
    maxHeight: '88%',
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    gap: spacing.sm + 2,
  },
  scrollBody: {
    gap: spacing.sm + 2,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  renameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  renameInput: {
    flex: 1,
  },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: 14,
  },
  smallBtn: {
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: {
    flex: 1,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.xs + 2,
  },
  pillBtn: {
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs + 1,
  },
  addSection: {
    gap: spacing.xs + 2,
  },
  candidateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  footer: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  footerBtn: {
    flex: 1,
    alignItems: 'center',
    borderRadius: radii.md,
    paddingVertical: spacing.sm + 4,
  },
  deleteBtnText: {
    color: '#ffffff',
  },
});
