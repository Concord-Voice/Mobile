/**
 * Accessible React Native content reporting modal (#243).
 *
 * Uses theme tokens for light/dark appearance, >=44pt touch targets, plain-text
 * evidence previews (never HTML/Markdown), explicit E2EE voluntary-disclosure
 * consent, consent-gated screenshot uploads with immediate temp-file cleanup,
 * and immediate snapshot wipe on close/submit.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { deleteAttachment, pickAttachment } from '../../ConcordCrypto';
import type { ConcordApi } from '../../core/ConcordApi';
import {
  COMMUNITY_POLICY_URL,
  MAX_DESCRIPTION_LEN,
  MAX_MESSAGE_DIGESTS,
  MAX_SCREENSHOT_BYTES,
  MAX_SCREENSHOT_DIGESTS,
  REPORT_CATEGORY_GROUPS,
  type DigestRef,
  type ReportCategory,
} from '../../services/reporting/canonicalReport';
import {
  getMyReportingStatus,
  REPORT_SCREENSHOT_ALLOWED_TYPES,
  submitContentReport,
  uploadReportScreenshot,
  type ReportingStatusValue,
} from '../../services/reporting/contentReportService';
import type { SnapshottedMessage } from '../../services/reporting/reportSnapshot';
import type { ReportTarget, SnapshotStatus } from '../../stores/contentReportStore';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from '../theme';

export interface ContentReportModalProps {
  visible: boolean;
  api: ConcordApi | null;
  reporterId: string | null;
  target: ReportTarget | null;
  snapshotStatus: SnapshotStatus;
  snapshots: ReadonlyArray<SnapshottedMessage>;
  skippedCount: number;
  preselectedIds: ReadonlyArray<string>;
  initialMessageMissing: boolean;
  snapshotError: string | null;
  onClearSnapshot: () => void;
  onClose: () => void;
}

interface ScreenshotItem {
  id: string;
  name: string;
  uri: string;
  status: 'uploading' | 'done' | 'error';
  objectId?: string;
  sha256?: string;
}

interface RestrictionState {
  status: ReportingStatusValue;
  timeoutUntil?: string;
}

function reportTitleFor(target: ReportTarget): string {
  if (target.contextType === 'server') return 'Report Server';
  if (target.contextType === 'user') return 'Report User';
  if (target.contextType === 'dm') return 'Report Conversation';
  if (target.initialMessageId) return 'Report Message';
  return 'Report Channel';
}

function formatTimeoutDate(raw?: string): string {
  if (!raw) return 'a future date';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString();
}

function submitErrorMessage(code: string): string {
  switch (code) {
    case 'reporting_unsupported':
      return 'Content reporting is not enabled on this server.';
    case 'replayed_nonce':
      return 'That report request was already used. Please submit again.';
    case 'invalid_signature':
      return 'Could not verify your device signing key. Please sign out and back in.';
    case 'request_too_large':
      return 'Your report is too large. Reduce the description or selected messages.';
    case 'rate_limited':
      return 'You have submitted too many reports recently. Please try again later.';
    case 'invalid_request':
      return 'Please check your report details and try again.';
    default:
      return 'Could not submit your report right now. Please try again.';
  }
}

function screenshotStatusLabel(status: ScreenshotItem['status']): string {
  if (status === 'uploading') return 'Uploading…';
  if (status === 'error') return 'Failed';
  return 'Ready';
}

export function ContentReportModal({
  visible,
  api,
  reporterId,
  target,
  snapshotStatus,
  snapshots,
  skippedCount,
  preselectedIds,
  initialMessageMissing,
  snapshotError,
  onClearSnapshot,
  onClose,
}: Readonly<ContentReportModalProps>) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [category, setCategory] = useState<ReportCategory | ''>('');
  const [description, setDescription] = useState('');
  const [selectionOverride, setSelectionOverride] = useState<ReadonlySet<string> | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [restriction, setRestriction] = useState<RestrictionState>({ status: 'active' });
  const [screenshots, setScreenshots] = useState<ScreenshotItem[]>([]);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const screenshotsRef = useRef<ScreenshotItem[]>([]);
  screenshotsRef.current = screenshots;
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const nextShotIdRef = useRef(0);
  const sessionGenRef = useRef(0);
  const mountedRef = useRef(true);

  const selectedIds = selectionOverride ?? new Set(preselectedIds);

  const clearScreenshots = useCallback(() => {
    for (const controller of uploadControllersRef.current.values()) {
      controller.abort();
    }
    uploadControllersRef.current.clear();
    for (const item of screenshotsRef.current) {
      deleteAttachment(item.uri).catch(() => {});
    }
    screenshotsRef.current = [];
    setScreenshots([]);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionGenRef.current += 1;
      clearScreenshots();
    };
  }, [clearScreenshots]);

  useEffect(() => {
    if (!visible || !api) return;
    const controller = new AbortController();
    getMyReportingStatus(api, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        setRestriction({
          status: result.status,
          timeoutUntil: result.timeoutUntil,
        });
      }
    });
    return () => controller.abort();
  }, [visible, api]);

  const handleClose = useCallback(() => {
    sessionGenRef.current += 1;
    clearScreenshots();
    setCategory('');
    setDescription('');
    setSelectionOverride(new Set());
    setConsentChecked(false);
    setScreenshotError(null);
    setErrorMessage(null);
    setSubmittedId(null);
    onClose();
  }, [clearScreenshots, onClose]);

  const handleSuspended = useCallback((timeoutUntil?: string) => {
    setRestriction({ status: timeoutUntil ? 'timeout' : 'revoked', timeoutUntil });
  }, []);

  const toggleMessage = useCallback(
    (messageId: string) => {
      setSelectionOverride(prev => {
        const next = new Set(prev ?? preselectedIds);
        if (next.has(messageId)) {
          next.delete(messageId);
        } else if (next.size < MAX_MESSAGE_DIGESTS) {
          next.add(messageId);
        }
        return next;
      });
    },
    [preselectedIds],
  );

  const handlePickScreenshot = useCallback(async () => {
    if (!api || !consentChecked || restriction.status !== 'active' || submitting) {
      return;
    }
    if (screenshotsRef.current.length >= MAX_SCREENSHOT_DIGESTS) {
      setScreenshotError(`You can attach up to ${MAX_SCREENSHOT_DIGESTS} screenshots.`);
      return;
    }
    const startGen = sessionGenRef.current;
    setScreenshotError(null);
    const picked = await pickAttachment('media').catch(() => null);
    if (!picked) return;
    if (!mountedRef.current || sessionGenRef.current !== startGen) {
      deleteAttachment(picked.uri).catch(() => {});
      return;
    }

    const mimeBase = picked.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
    if (!(REPORT_SCREENSHOT_ALLOWED_TYPES as ReadonlyArray<string>).includes(mimeBase)) {
      deleteAttachment(picked.uri).catch(() => {});
      setScreenshotError('Only PNG, JPEG, and WebP images can be attached.');
      return;
    }
    if (picked.size <= 0 || picked.size > MAX_SCREENSHOT_BYTES) {
      deleteAttachment(picked.uri).catch(() => {});
      setScreenshotError('Each screenshot must be under 10 MB.');
      return;
    }
    if (screenshotsRef.current.length >= MAX_SCREENSHOT_DIGESTS) {
      deleteAttachment(picked.uri).catch(() => {});
      setScreenshotError(`You can attach up to ${MAX_SCREENSHOT_DIGESTS} screenshots.`);
      return;
    }

    nextShotIdRef.current += 1;
    const id = `shot-${Date.now()}-${nextShotIdRef.current}`;
    const item: ScreenshotItem = {
      id,
      name: picked.name || 'screenshot.png',
      uri: picked.uri,
      status: 'uploading',
    };
    const nextList = [...screenshotsRef.current, item];
    screenshotsRef.current = nextList;
    setScreenshots(nextList);

    const controller = new AbortController();
    uploadControllersRef.current.set(id, controller);
    const result = await uploadReportScreenshot(api, picked, controller.signal);
    uploadControllersRef.current.delete(id);
    if (controller.signal.aborted) return;

    if (result.ok) {
      setScreenshots(prev => {
        const updated = prev.map(s =>
          s.id === id
            ? { ...s, status: 'done' as const, objectId: result.id, sha256: result.sha256 }
            : s,
        );
        screenshotsRef.current = updated;
        return updated;
      });
      return;
    }

    setScreenshots(prev => {
      const updated = prev.map(s => (s.id === id ? { ...s, status: 'error' as const } : s));
      screenshotsRef.current = updated;
      return updated;
    });

    if (result.code === 'reporting_suspended') {
      handleSuspended(result.timeoutUntil);
      return;
    }
    if (result.code === 'screenshot_quota_exceeded') {
      setScreenshotError('Screenshot upload limit reached. Please wait and try again.');
      return;
    }
    if (result.code === 'invalid_screenshot' || result.code === 'request_too_large') {
      setScreenshotError('That image was rejected. Use a valid PNG, JPEG, or WebP under 10 MB.');
      return;
    }
    setScreenshotError('A screenshot failed to upload. Remove it and try again.');
  }, [api, consentChecked, handleSuspended, restriction.status, submitting]);

  const handleRemoveScreenshot = useCallback((id: string) => {
    const controller = uploadControllersRef.current.get(id);
    if (controller) {
      controller.abort();
      uploadControllersRef.current.delete(id);
    }
    setScreenshots(prev => {
      const found = prev.find(s => s.id === id);
      if (found) deleteAttachment(found.uri).catch(() => {});
      const next = prev.filter(s => s.id !== id);
      screenshotsRef.current = next;
      return next;
    });
  }, []);

  const isMessageContext = target?.contextType === 'channel' || target?.contextType === 'dm';
  const isRestricted = restriction.status !== 'active';
  const isUploading = screenshots.some(s => s.status === 'uploading');
  const hasFailedScreenshot = screenshots.some(s => s.status === 'error');
  const hasContent =
    description.trim().length > 0 || selectedIds.size > 0 || screenshots.length > 0;
  const canSubmit =
    Boolean(target) &&
    Boolean(api) &&
    Boolean(reporterId) &&
    !isRestricted &&
    category !== '' &&
    consentChecked &&
    hasContent &&
    !isUploading &&
    !hasFailedScreenshot &&
    !submitting;

  const handleSubmit = async () => {
    if (!target || !api || !reporterId || !category || !canSubmit) return;
    setSubmitting(true);
    setErrorMessage(null);

    const screenshotDigests: DigestRef[] = [];
    for (const item of screenshotsRef.current) {
      if (item.status === 'done' && item.objectId && item.sha256) {
        screenshotDigests.push({ id: item.objectId, sha256: item.sha256 });
      }
    }

    const startGen = sessionGenRef.current;
    const selectedMessages = snapshots.filter(m => selectedIds.has(m.messageId));
    const result = await submitContentReport(api, {
      reporterId,
      contextType: target.contextType,
      contextId: target.contextId,
      targetUserId: target.targetUserId,
      category,
      description: description.trim(),
      selectedMessages,
      screenshotDigests,
    });

    if (!mountedRef.current || sessionGenRef.current !== startGen) {
      return;
    }

    setSubmitting(false);

    if (result.ok) {
      clearScreenshots();
      onClearSnapshot();
      setDescription('');
      setSelectionOverride(new Set());
      setSubmittedId(result.reportId || 'submitted');
      return;
    }

    if (result.code === 'reporting_suspended') {
      handleSuspended(result.timeoutUntil);
      return;
    }

    setErrorMessage(submitErrorMessage(result.code));
  };

  const openPolicyLink = () => {
    Linking.openURL(COMMUNITY_POLICY_URL).catch(() => {});
  };

  if (!visible || !target) return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={handleClose}>
      <View
        style={[
          styles.container,
          {
            backgroundColor: theme.bgPrimary,
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
          },
        ]}
      >
        <View style={[styles.header, { borderBottomColor: theme.border }]}>
          <Text style={[displayFontStyle(18), { color: theme.text }]}>
            {reportTitleFor(target)}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close report form"
            style={styles.touchTarget}
            onPress={handleClose}
          >
            <Text style={[bodyFontStyle(15, true), { color: theme.linkColor }]}>Close</Text>
          </Pressable>
        </View>

        {submittedId ? (
          <View style={styles.successBox}>
            <Text style={[bodyFontStyle(16, true), { color: theme.text }]}>
              Report submitted.
            </Text>
            <Text style={[bodyFontStyle(14), { color: theme.textSecondary }]}>
              Thank you for helping keep the Concord Voice Network safe. Selected evidence has been
              cleared from memory. Your identity is not shared with the reported user or server.
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Done"
              style={[styles.primaryBtn, { backgroundColor: theme.accent }]}
              onPress={handleClose}
            >
              <Text style={[bodyFontStyle(15, true), { color: theme.onBrand }]}>Done</Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.scroll}>
            {target.label ? (
              <Text style={[bodyFontStyle(14), { color: theme.textSecondary }]}>
                Reporting: <Text style={bodyFontStyle(14, true)}>{target.label}</Text>
              </Text>
            ) : null}

            {isRestricted ? (
              <View
                accessibilityRole="alert"
                style={[styles.banner, { borderColor: theme.danger, backgroundColor: theme.bgTertiary }]}
              >
                <Text style={[bodyFontStyle(14, true), { color: theme.danger }]}>
                  {restriction.status === 'revoked'
                    ? 'Reporting access revoked'
                    : 'Reporting temporarily paused'}
                </Text>
                <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
                  {restriction.status === 'revoked'
                    ? 'Your ability to submit content reports has been revoked due to repeated policy violations. Normal chat and voice are unaffected.'
                    : `You cannot submit reports until ${formatTimeoutDate(restriction.timeoutUntil)}. Normal chat and voice are unaffected.`}
                </Text>
              </View>
            ) : null}

            {errorMessage ? (
              <View
                accessibilityRole="alert"
                style={[styles.banner, { borderColor: theme.danger, backgroundColor: theme.bgTertiary }]}
              >
                <Text style={[bodyFontStyle(13), { color: theme.danger }]}>{errorMessage}</Text>
              </View>
            ) : null}

            <View style={styles.section}>
              <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>
                Violation category
              </Text>
              {REPORT_CATEGORY_GROUPS.map(group => (
                <View key={group.id} style={styles.group}>
                  <Text style={[bodyFontStyle(12, true), { color: theme.textMuted }]}>
                    {group.label}
                  </Text>
                  {group.options.map(opt => {
                    const selected = category === opt.value;
                    return (
                      <Pressable
                        key={opt.value}
                        accessibilityRole="radio"
                        accessibilityLabel={opt.label}
                        accessibilityState={{ checked: selected, disabled: isRestricted || submitting }}
                        disabled={isRestricted || submitting}
                        style={[
                          styles.optionRow,
                          {
                            borderColor: selected ? theme.accent : theme.border,
                            backgroundColor: selected ? theme.bgActive : theme.bgSecondary,
                          },
                        ]}
                        onPress={() => setCategory(opt.value)}
                      >
                        <Text style={[bodyFontStyle(14, selected), { color: theme.text }]}>
                          {opt.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </View>

            {isMessageContext ? (
              <View style={styles.section}>
                <View style={styles.rowBetween}>
                  <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>
                    Message evidence
                  </Text>
                  <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
                    {selectedIds.size} / {MAX_MESSAGE_DIGESTS} selected
                  </Text>
                </View>

                {snapshotStatus === 'loading' ? (
                  <Text style={[bodyFontStyle(13), { color: theme.textMuted }]}>
                    Decrypting recent message snapshot locally…
                  </Text>
                ) : null}

                {snapshotStatus === 'error' ? (
                  <Text
                    accessibilityRole="alert"
                    style={[bodyFontStyle(13), { color: theme.danger }]}
                  >
                    {snapshotError ?? 'Could not capture message evidence.'}
                  </Text>
                ) : null}

                {snapshotStatus === 'ready' && snapshots.length === 0 ? (
                  <Text style={[bodyFontStyle(13), { color: theme.textMuted }]}>
                    No decryptable messages were captured.
                  </Text>
                ) : null}

                {snapshotStatus === 'ready' && snapshots.length > 0
                  ? snapshots.map(msg => {
                      const checked = selectedIds.has(msg.messageId);
                      return (
                        <Pressable
                          key={msg.messageId}
                          accessibilityRole="checkbox"
                          accessibilityLabel={`Include message from ${msg.authorLabel}, ${formatTimeoutDate(msg.createdAt)}: ${msg.plaintext}`}
                          accessibilityState={{ checked, disabled: isRestricted || submitting }}
                          disabled={isRestricted || submitting}
                          style={[
                            styles.evidenceRow,
                            {
                              borderColor: checked ? theme.accent : theme.border,
                              backgroundColor: theme.bgSecondary,
                            },
                          ]}
                          onPress={() => toggleMessage(msg.messageId)}
                        >
                          <Text style={[bodyFontStyle(12, true), { color: theme.textSecondary }]}>
                            {checked ? '☑ ' : '☐ '}
                            {msg.authorLabel} · {formatTimeoutDate(msg.createdAt)}
                          </Text>
                          <Text style={[bodyFontStyle(13), { color: theme.text }]}>
                            {msg.plaintext}
                          </Text>
                        </Pressable>
                      );
                    })
                  : null}

                {skippedCount > 0 ? (
                  <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
                    {skippedCount} message{skippedCount === 1 ? '' : 's'} could not be decrypted or
                    were system entries and were skipped.
                  </Text>
                ) : null}

                {snapshotStatus === 'ready' && initialMessageMissing ? (
                  <Text
                    accessibilityRole="alert"
                    style={[bodyFontStyle(12), { color: theme.danger }]}
                  >
                    The selected message was outside the recent captured window or could not be
                    decrypted. Describe the incident below or attach a screenshot.
                  </Text>
                ) : null}
              </View>
            ) : null}

            <View style={styles.section}>
              <View style={styles.rowBetween}>
                <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>Description</Text>
                <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
                  {description.length} / {MAX_DESCRIPTION_LEN}
                </Text>
              </View>
              <TextInput
                accessibilityLabel="Report description"
                style={[
                  styles.input,
                  {
                    color: theme.text,
                    borderColor: theme.border,
                    backgroundColor: theme.bgSecondary,
                  },
                ]}
                multiline
                maxLength={MAX_DESCRIPTION_LEN}
                editable={!isRestricted && !submitting}
                value={description}
                onChangeText={setDescription}
                placeholder="Explain what happened and why it violates the Community Policy…"
                placeholderTextColor={theme.textMuted}
              />
            </View>

            <View style={styles.section}>
              <View style={styles.rowBetween}>
                <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>
                  Optional screenshots
                </Text>
                <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
                  {screenshots.length} / {MAX_SCREENSHOT_DIGESTS}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Attach screenshot"
                disabled={
                  isRestricted ||
                  submitting ||
                  !consentChecked ||
                  screenshots.length >= MAX_SCREENSHOT_DIGESTS
                }
                style={[
                  styles.secondaryBtn,
                  { borderColor: theme.border },
                  (!consentChecked || isRestricted) && styles.disabledBtn,
                ]}
                onPress={() => {
                  handlePickScreenshot().catch(() => {});
                }}
              >
                <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>
                  Attach screenshot
                </Text>
              </Pressable>
              {!consentChecked && !isRestricted ? (
                <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
                  Confirm the disclosure notice below before attaching screenshots.
                </Text>
              ) : null}
              {screenshotError ? (
                <Text
                  accessibilityRole="alert"
                  style={[bodyFontStyle(12), { color: theme.danger }]}
                >
                  {screenshotError}
                </Text>
              ) : null}
              {screenshots.map(item => (
                <View
                  key={item.id}
                  style={[styles.shotRow, { borderColor: theme.border, backgroundColor: theme.bgSecondary }]}
                >
                  <Text numberOfLines={1} style={[bodyFontStyle(13), styles.flex, { color: theme.text }]}>
                    {item.name} · {screenshotStatusLabel(item.status)}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${item.name}`}
                    style={styles.touchTarget}
                    onPress={() => handleRemoveScreenshot(item.id)}
                  >
                    <Text style={[bodyFontStyle(13, true), { color: theme.danger }]}>Remove</Text>
                  </Pressable>
                </View>
              ))}
            </View>

            <View style={[styles.disclosure, { borderColor: theme.border, backgroundColor: theme.bgSecondary }]}>
              <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
                Only the messages and screenshots you explicitly select above will be sent decrypted
                to Concord Voice solely for policy review. Channel and DM encryption keys are never
                shared. Your reporter identity is not shared with the reported user or server.
              </Text>
              <Pressable
                accessibilityRole="link"
                accessibilityLabel="Read Community Policy"
                style={styles.touchTarget}
                onPress={openPolicyLink}
              >
                <Text style={[bodyFontStyle(13, true), { color: theme.linkColor }]}>
                  Community Policy
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityLabel="I understand the selected evidence will be sent decrypted for policy review"
                accessibilityState={{ checked: consentChecked, disabled: isRestricted || submitting }}
                disabled={isRestricted || submitting}
                style={styles.consentRow}
                onPress={() => setConsentChecked(v => !v)}
              >
                <Text style={[bodyFontStyle(14), { color: theme.text }]}>
                  {consentChecked ? '☑ ' : '☐ '}I understand the selected evidence will be sent
                  decrypted for policy review and confirm this report is made in good faith.
                </Text>
              </Pressable>
            </View>

            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Cancel"
                disabled={submitting}
                style={[styles.secondaryBtn, styles.flex, { borderColor: theme.border }]}
                onPress={handleClose}
              >
                <Text style={[bodyFontStyle(15), { color: theme.text }]}>Cancel</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Submit Report"
                accessibilityState={{ disabled: !canSubmit }}
                disabled={!canSubmit}
                style={[
                  styles.primaryBtn,
                  styles.flex,
                  { backgroundColor: theme.accent },
                  !canSubmit && styles.disabledBtn,
                ]}
                onPress={() => {
                  handleSubmit().catch(() => {});
                }}
              >
                <Text style={[bodyFontStyle(15, true), { color: theme.onBrand }]}>
                  {submitting ? 'Submitting…' : 'Submit Report'}
                </Text>
              </Pressable>
            </View>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  touchTarget: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scroll: {
    padding: spacing.lg,
    gap: spacing.md,
    paddingBottom: 40,
  },
  section: { gap: spacing.sm },
  group: { gap: 6 },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  optionRow: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  evidenceRow: {
    padding: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: 4,
  },
  input: {
    minHeight: 100,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    textAlignVertical: 'top',
  },
  banner: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: 4,
  },
  shotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    minHeight: 44,
  },
  disclosure: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.xs,
  },
  consentRow: {
    minHeight: 44,
    justifyContent: 'center',
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  primaryBtn: {
    minHeight: 44,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  secondaryBtn: {
    minHeight: 44,
    borderRadius: radii.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  successBox: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  disabledBtn: { opacity: 0.5 },
  flex: { flex: 1 },
});
