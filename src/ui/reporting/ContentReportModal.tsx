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

function screenshotErrorMessage(code: string): string {
  if (code === 'screenshot_quota_exceeded') {
    return 'Screenshot upload limit reached. Please wait and try again.';
  }
  if (code === 'invalid_screenshot' || code === 'request_too_large') {
    return 'That image was rejected. Use a valid PNG, JPEG, or WebP under 10 MB.';
  }
  return 'A screenshot failed to upload. Remove it and try again.';
}

function screenshotStatusLabel(status: ScreenshotItem['status']): string {
  if (status === 'uploading') return 'Uploading…';
  if (status === 'error') return 'Failed';
  return 'Ready';
}

function ReportRestrictionBanner({ restriction }: Readonly<{ restriction: RestrictionState }>) {
  const theme = useTheme();
  if (restriction.status === 'active') return null;
  const title =
    restriction.status === 'revoked'
      ? 'Reporting access revoked'
      : 'Reporting temporarily paused';
  const body =
    restriction.status === 'revoked'
      ? 'Your ability to submit content reports has been revoked due to repeated policy violations. Normal chat and voice are unaffected.'
      : `You cannot submit reports until ${formatTimeoutDate(restriction.timeoutUntil)}. Normal chat and voice are unaffected.`;
  return (
    <View
      accessibilityRole="alert"
      style={[styles.banner, { borderColor: theme.danger, backgroundColor: theme.bgTertiary }]}
    >
      <Text style={[bodyFontStyle(14, true), { color: theme.danger }]}>{title}</Text>
      <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>{body}</Text>
    </View>
  );
}

function ReportSuccessView({ onDone }: Readonly<{ onDone: () => void }>) {
  const theme = useTheme();
  return (
    <View style={styles.successBox}>
      <Text style={[bodyFontStyle(16, true), { color: theme.text }]}>Report submitted.</Text>
      <Text style={[bodyFontStyle(14), { color: theme.textSecondary }]}>
        Thank you for helping keep the Concord Voice Network safe. Selected evidence has been
        cleared from memory. Your identity is not shared with the reported user or server.
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Done"
        style={[styles.primaryBtn, { backgroundColor: theme.accent }]}
        onPress={onDone}
      >
        <Text style={[bodyFontStyle(15, true), { color: theme.onBrand }]}>Done</Text>
      </Pressable>
    </View>
  );
}

function ReportCategorySection({
  category,
  disabled,
  onSelect,
}: Readonly<{
  category: ReportCategory | '';
  disabled: boolean;
  onSelect: (value: ReportCategory) => void;
}>) {
  const theme = useTheme();
  return (
    <View style={styles.section}>
      <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>Violation category</Text>
      {REPORT_CATEGORY_GROUPS.map(group => (
        <View key={group.id} style={styles.group}>
          <Text style={[bodyFontStyle(12, true), { color: theme.textMuted }]}>{group.label}</Text>
          {group.options.map(opt => {
            const selected = category === opt.value;
            return (
              <Pressable
                key={opt.value}
                accessibilityRole="radio"
                accessibilityLabel={opt.label}
                accessibilityState={{ checked: selected, disabled }}
                disabled={disabled}
                style={[
                  styles.optionRow,
                  {
                    borderColor: selected ? theme.accent : theme.border,
                    backgroundColor: selected ? theme.bgActive : theme.bgSecondary,
                  },
                ]}
                onPress={() => onSelect(opt.value)}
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
  );
}

function ReportEvidenceSection({
  snapshotStatus,
  snapshots,
  selectedIds,
  skippedCount,
  initialMessageMissing,
  snapshotError,
  disabled,
  onToggle,
}: Readonly<{
  snapshotStatus: SnapshotStatus;
  snapshots: ReadonlyArray<SnapshottedMessage>;
  selectedIds: ReadonlySet<string>;
  skippedCount: number;
  initialMessageMissing: boolean;
  snapshotError: string | null;
  disabled: boolean;
  onToggle: (messageId: string) => void;
}>) {
  const theme = useTheme();
  return (
    <View style={styles.section}>
      <View style={styles.rowBetween}>
        <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>Message evidence</Text>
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
        <Text accessibilityRole="alert" style={[bodyFontStyle(13), { color: theme.danger }]}>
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
            const dateLabel = formatTimeoutDate(msg.createdAt);
            return (
              <Pressable
                key={msg.messageId}
                accessibilityRole="checkbox"
                accessibilityLabel={`Include message from ${msg.authorLabel}, ${dateLabel}: ${msg.plaintext}`}
                accessibilityState={{ checked, disabled }}
                disabled={disabled}
                style={[
                  styles.evidenceRow,
                  {
                    borderColor: checked ? theme.accent : theme.border,
                    backgroundColor: theme.bgSecondary,
                  },
                ]}
                onPress={() => onToggle(msg.messageId)}
              >
                <Text style={[bodyFontStyle(12, true), { color: theme.textSecondary }]}>
                  {checked ? '☑ ' : '☐ '}
                  {msg.authorLabel} · {dateLabel}
                </Text>
                <Text style={[bodyFontStyle(13), { color: theme.text }]}>{msg.plaintext}</Text>
              </Pressable>
            );
          })
        : null}

      {skippedCount > 0 ? (
        <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
          {skippedCount} message{skippedCount === 1 ? '' : 's'} could not be decrypted or were
          system entries and were skipped.
        </Text>
      ) : null}

      {snapshotStatus === 'ready' && initialMessageMissing ? (
        <Text accessibilityRole="alert" style={[bodyFontStyle(12), { color: theme.danger }]}>
          The selected message was outside the recent captured window or could not be decrypted.
          Describe the incident below or attach a screenshot.
        </Text>
      ) : null}
    </View>
  );
}

function ReportScreenshotSection({
  screenshots,
  screenshotError,
  consentChecked,
  isRestricted,
  submitting,
  onAttach,
  onRemove,
}: Readonly<{
  screenshots: ReadonlyArray<ScreenshotItem>;
  screenshotError: string | null;
  consentChecked: boolean;
  isRestricted: boolean;
  submitting: boolean;
  onAttach: () => void;
  onRemove: (id: string) => void;
}>) {
  const theme = useTheme();
  const attachDisabled =
    isRestricted || submitting || !consentChecked || screenshots.length >= MAX_SCREENSHOT_DIGESTS;
  return (
    <View style={styles.section}>
      <View style={styles.rowBetween}>
        <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>Optional screenshots</Text>
        <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
          {screenshots.length} / {MAX_SCREENSHOT_DIGESTS}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Attach screenshot"
        disabled={attachDisabled}
        style={[
          styles.secondaryBtn,
          { borderColor: theme.border },
          (!consentChecked || isRestricted) && styles.disabledBtn,
        ]}
        onPress={onAttach}
      >
        <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>Attach screenshot</Text>
      </Pressable>
      {!consentChecked && !isRestricted ? (
        <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
          Confirm the disclosure notice below before attaching screenshots.
        </Text>
      ) : null}
      {screenshotError ? (
        <Text accessibilityRole="alert" style={[bodyFontStyle(12), { color: theme.danger }]}>
          {screenshotError}
        </Text>
      ) : null}
      {screenshots.map(item => (
        <View
          key={item.id}
          style={[
            styles.shotRow,
            { borderColor: theme.border, backgroundColor: theme.bgSecondary },
          ]}
        >
          <Text numberOfLines={1} style={[bodyFontStyle(13), styles.flex, { color: theme.text }]}>
            {item.name} · {screenshotStatusLabel(item.status)}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove ${item.name}`}
            style={styles.touchTarget}
            onPress={() => onRemove(item.id)}
          >
            <Text style={[bodyFontStyle(13, true), { color: theme.danger }]}>Remove</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}

function validatePickedScreenshot(
  picked: { uri: string; mimeType: string; size: number },
  currentCount: number,
): string | null {
  const mimeBase = picked.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!(REPORT_SCREENSHOT_ALLOWED_TYPES as ReadonlyArray<string>).includes(mimeBase)) {
    return 'Only PNG, JPEG, and WebP images can be attached.';
  }
  if (picked.size <= 0 || picked.size > MAX_SCREENSHOT_BYTES) {
    return 'Each screenshot must be under 10 MB.';
  }
  if (currentCount >= MAX_SCREENSHOT_DIGESTS) {
    return `You can attach up to ${MAX_SCREENSHOT_DIGESTS} screenshots.`;
  }
  return null;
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
    getMyReportingStatus(api, controller.signal)
      .then(result => {
        if (!controller.signal.aborted && result.ok) {
          setRestriction({ status: result.status, timeoutUntil: result.timeoutUntil });
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [visible, api]);

  const handleClose = useCallback(() => {
    sessionGenRef.current += 1;
    clearScreenshots();
    setSubmitting(false);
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
    if (!api || !consentChecked || restriction.status !== 'active' || submitting) return;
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

    const validationError = validatePickedScreenshot(picked, screenshotsRef.current.length);
    if (validationError) {
      deleteAttachment(picked.uri).catch(() => {});
      setScreenshotError(validationError);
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
    screenshotsRef.current = [...screenshotsRef.current, item];
    setScreenshots(screenshotsRef.current);

    const controller = new AbortController();
    uploadControllersRef.current.set(id, controller);
    const result = await uploadReportScreenshot(api, picked, controller.signal);
    uploadControllersRef.current.delete(id);
    if (controller.signal.aborted || !mountedRef.current || sessionGenRef.current !== startGen) {
      return;
    }

    const nextStatus = result.ok ? ('done' as const) : ('error' as const);
    setScreenshots(prev => {
      const updated = prev.map(s =>
        s.id === id
          ? {
              ...s,
              status: nextStatus,
              ...(result.ok ? { objectId: result.id, sha256: result.sha256 } : {}),
            }
          : s,
      );
      screenshotsRef.current = updated;
      return updated;
    });

    if (result.ok) return;
    if (result.code === 'reporting_suspended') {
      handleSuspended(result.timeoutUntil);
      return;
    }
    setScreenshotError(screenshotErrorMessage(result.code));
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
  const controlsDisabled = isRestricted || submitting;
  const isUploading = screenshots.some(s => s.status === 'uploading');
  const hasFailedScreenshot = screenshots.some(s => s.status === 'error');
  const hasContent =
    description.trim().length > 0 || selectedIds.size > 0 || screenshots.length > 0;
  const canSubmit =
    Boolean(target && api && reporterId) &&
    !controlsDisabled &&
    category !== '' &&
    consentChecked &&
    hasContent &&
    !isUploading &&
    !hasFailedScreenshot;

  const handleSubmit = async () => {
    if (!target || !api || !reporterId || !category || !canSubmit) return;
    setSubmitting(true);
    setErrorMessage(null);

    const screenshotDigests: DigestRef[] = screenshotsRef.current
      .filter((s): s is ScreenshotItem & { objectId: string; sha256: string } =>
        Boolean(s.status === 'done' && s.objectId && s.sha256),
      )
      .map(s => ({ id: s.objectId, sha256: s.sha256 }));

    const startGen = sessionGenRef.current;
    const result = await submitContentReport(api, {
      reporterId,
      contextType: target.contextType,
      contextId: target.contextId,
      targetUserId: target.targetUserId,
      category,
      description: description.trim(),
      selectedMessages: snapshots.filter(m => selectedIds.has(m.messageId)),
      screenshotDigests,
    });
    if (!mountedRef.current || sessionGenRef.current !== startGen) return;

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

  if (!visible || !target) return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={handleClose}>
      <View
        style={[
          styles.container,
          { backgroundColor: theme.bgPrimary, paddingTop: insets.top, paddingBottom: insets.bottom },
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
          <ReportSuccessView onDone={handleClose} />
        ) : (
          <ScrollView contentContainerStyle={styles.scroll}>
            {target.label ? (
              <Text style={[bodyFontStyle(14), { color: theme.textSecondary }]}>
                Reporting: <Text style={bodyFontStyle(14, true)}>{target.label}</Text>
              </Text>
            ) : null}

            <ReportRestrictionBanner restriction={restriction} />

            {errorMessage ? (
              <View
                accessibilityRole="alert"
                style={[styles.banner, { borderColor: theme.danger, backgroundColor: theme.bgTertiary }]}
              >
                <Text style={[bodyFontStyle(13), { color: theme.danger }]}>{errorMessage}</Text>
              </View>
            ) : null}

            <ReportCategorySection
              category={category}
              disabled={controlsDisabled}
              onSelect={setCategory}
            />

            {isMessageContext ? (
              <ReportEvidenceSection
                snapshotStatus={snapshotStatus}
                snapshots={snapshots}
                selectedIds={selectedIds}
                skippedCount={skippedCount}
                initialMessageMissing={initialMessageMissing}
                snapshotError={snapshotError}
                disabled={controlsDisabled}
                onToggle={toggleMessage}
              />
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
                  { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgSecondary },
                ]}
                multiline
                maxLength={MAX_DESCRIPTION_LEN}
                editable={!controlsDisabled}
                value={description}
                onChangeText={setDescription}
                placeholder="Explain what happened and why it violates the Community Policy…"
                placeholderTextColor={theme.textMuted}
              />
            </View>

            <ReportScreenshotSection
              screenshots={screenshots}
              screenshotError={screenshotError}
              consentChecked={consentChecked}
              isRestricted={isRestricted}
              submitting={submitting}
              onAttach={() => {
                handlePickScreenshot().catch(() => {});
              }}
              onRemove={handleRemoveScreenshot}
            />

            <View
              style={[styles.disclosure, { borderColor: theme.border, backgroundColor: theme.bgSecondary }]}
            >
              <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
                Only the messages and screenshots you explicitly select above will be sent decrypted
                to Concord Voice solely for policy review. Channel and DM encryption keys are never
                shared. Your reporter identity is not shared with the reported user or server.
              </Text>
              <Pressable
                accessibilityRole="link"
                accessibilityLabel="Read Community Policy"
                style={styles.touchTarget}
                onPress={() => {
                  Linking.openURL(COMMUNITY_POLICY_URL).catch(() => {});
                }}
              >
                <Text style={[bodyFontStyle(13, true), { color: theme.linkColor }]}>
                  Community Policy
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityLabel="I understand the selected evidence will be sent decrypted for policy review"
                accessibilityState={{ checked: consentChecked, disabled: controlsDisabled }}
                disabled={controlsDisabled}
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
