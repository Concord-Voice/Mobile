/**
 * Client-side link preview card matching Desktop LinkPreviewCard.tsx standards:
 * - Explicit IP-disclosure prompt for untrusted domains
 * - Rich provider metadata & CTA (YouTube, Spotify, Apple Music, TikTok, Instagram)
 * - The real host always shown, and confirmed before the link opens
 * - Prefers safe mobile alternate URL (`preferredUrl ?? finalUrl`) when opening
 */
import { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  fetchMobileLinkPreview,
  type MobileLinkPreviewData,
} from '../../services/linkPreviewService';
import { useLinkPreviewStore } from '../../stores/linkPreviewStore';
import { useSecurityStore } from '../../stores/securityStore';
import {
  deriveTrustDomain,
  evaluateLinkPreviewPolicy,
  type LinkPreviewErrorReason,
  type LinkPreviewPolicy,
  type LinkPreviewProvider,
} from '../../utils/linkPreview';
import { bodyFontStyle, radii, useTheme } from '../theme';
import { Icon } from './Icon';
import { confirmOpenLink } from './MessageMarkdown';

export interface LinkPreviewCardProps {
  readonly messageId: string;
  readonly canonicalUrl: string;
  readonly hostname: string;
  readonly mode: 'auto' | 'on-demand-loaded' | 'prompt';
  readonly policy: LinkPreviewPolicy;
}

const ERROR_COPY: Readonly<Partial<Record<LinkPreviewErrorReason, string>>> = {
  blocked_address: 'Preview blocked for network safety.',
  unsupported_scheme: 'Only HTTPS links can be previewed.',
  timeout: 'Link preview timed out.',
  rate_limited: 'Too many previews requested. Try again shortly.',
  unsupported_content: 'This link is not a previewable web page.',
  no_metadata: 'No preview metadata available.',
  policy_denied: 'This link leads to a site you have not trusted.',
};

const PROVIDER_CTA: Readonly<Record<LinkPreviewProvider, string>> = {
  youtube: 'Watch on YouTube',
  spotify: 'Listen on Spotify',
  apple_music: 'Listen on Apple Music',
  tiktok: 'Watch on TikTok',
  instagram: 'View on Instagram',
};

function formatDuration(seconds: number | null | undefined): string | null {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return null;
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/** Asks before the device contacts a site that the policy does not trust yet. */
function PromptCard({
  hostname,
  policy,
  unlockKey,
}: Readonly<{
  hostname: string;
  policy: LinkPreviewPolicy;
  unlockKey: string;
}>) {
  const theme = useTheme();
  const unlockOnDemand = useLinkPreviewStore(s => s.unlockOnDemand);
  const trustDomain = useLinkPreviewStore(s => s.trustDomain);
  const [trustError, setTrustError] = useState<string | null>(null);

  const trustTarget = deriveTrustDomain(hostname);
  const canTrust =
    trustTarget !== null &&
    evaluateLinkPreviewPolicy(hostname, policy) === 'deny';

  const handleTrust = (target: string) => {
    const res = trustDomain(target);
    if (!res.ok) {
      setTrustError(
        res.error === 'list_full'
          ? 'Trusted domain limit reached.'
          : 'Could not trust this domain.',
      );
      return;
    }
    setTrustError(null);
  };

  return (
    <View
      style={[
        styles.promptCard,
        { backgroundColor: theme.bgTertiary, borderColor: theme.border },
      ]}
    >
      <Text
        numberOfLines={1}
        style={[bodyFontStyle(12, true), { color: theme.textSecondary }]}
      >
        {hostname}
      </Text>
      <View style={styles.promptActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Preview link from ${hostname}`}
          style={[
            styles.promptBtn,
            { backgroundColor: theme.bgActive, borderColor: theme.border },
          ]}
          onPress={() => unlockOnDemand(unlockKey)}
        >
          <Text style={[bodyFontStyle(12, true), { color: theme.text }]}>
            Preview link
          </Text>
        </Pressable>
        {canTrust && trustTarget ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Trust all links from ${trustTarget}`}
            style={styles.trustBtn}
            onPress={() => handleTrust(trustTarget)}
          >
            <Text style={[bodyFontStyle(12), { color: theme.linkColor }]}>
              Trust {trustTarget}
            </Text>
          </Pressable>
        ) : null}
      </View>
      <Text style={[bodyFontStyle(11), { color: theme.textMuted }]}>
        Fetched directly from your device (site sees your IP)
      </Text>
      {trustError ? (
        <Text style={[bodyFontStyle(11), { color: theme.danger }]}>
          {trustError}
        </Text>
      ) : null}
    </View>
  );
}

function ErrorCard({
  hostname,
  error,
  onRetry,
}: Readonly<{
  hostname: string;
  error: LinkPreviewErrorReason;
  onRetry: () => void;
}>) {
  const theme = useTheme();
  const msg = ERROR_COPY[error] ?? 'Could not load this preview.';
  const canRetry = error === 'network_error' || error === 'timeout';
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.bgTertiary, borderColor: theme.border },
      ]}
    >
      <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>{msg}</Text>
      {canRetry ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Retry preview for ${hostname}`}
          hitSlop={8}
          onPress={onRetry}
        >
          <Text style={[bodyFontStyle(12, true), { color: theme.linkColor }]}>
            Retry
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function LinkPreviewCard({
  messageId,
  canonicalUrl,
  hostname,
  mode,
  policy,
}: Readonly<LinkPreviewCardProps>) {
  const theme = useTheme();
  const unlockKey = `${messageId}\u0000${canonicalUrl}`;
  const isDismissed = useLinkPreviewStore(s => s.dismissed.has(unlockKey));
  const getCachedPreview = useLinkPreviewStore(s => s.getCachedPreview);
  const cachePreview = useLinkPreviewStore(s => s.cachePreview);
  const dismiss = useLinkPreviewStore(s => s.dismiss);

  const [preview, setPreview] = useState<MobileLinkPreviewData | null>(() =>
    mode === 'prompt' ? null : (getCachedPreview(canonicalUrl) ?? null),
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<LinkPreviewErrorReason | null>(null);
  const [attempt, setAttempt] = useState(0);
  const locked = useSecurityStore(s => s.locked);

  useEffect(() => {
    if (locked) {
      // The card stays mounted under the lock screen, so it drops its copy too.
      setPreview(null);
      setLoading(false);
      return;
    }
    if (mode === 'prompt' || isDismissed) return;
    const cached = getCachedPreview(canonicalUrl);
    if (cached) {
      setPreview(cached);
      setError(null);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    setError(null);
    fetchMobileLinkPreview({
      url: canonicalUrl,
      trigger: mode === 'auto' ? 'auto' : 'on-demand',
      policy,
    })
      .then(result => {
        if (!live) return;
        if (result.ok) {
          cachePreview(canonicalUrl, result.preview);
          setPreview(result.preview);
        } else {
          setError(result.reason);
        }
      })
      .catch(() => {
        if (live) setError('network_error');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [
    locked,
    attempt,
    mode,
    isDismissed,
    canonicalUrl,
    policy,
    getCachedPreview,
    cachePreview,
  ]);

  if (isDismissed) return null;

  if (mode === 'prompt') {
    return (
      <PromptCard hostname={hostname} policy={policy} unlockKey={unlockKey} />
    );
  }

  if (loading && !preview) {
    return (
      <View
        style={[
          styles.card,
          { backgroundColor: theme.bgTertiary, borderColor: theme.border },
        ]}
      >
        <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
          Loading preview for {hostname}…
        </Text>
      </View>
    );
  }

  if (error && !preview) {
    return (
      <ErrorCard
        hostname={hostname}
        error={error}
        onRetry={() => setAttempt(n => n + 1)}
      />
    );
  }

  if (!preview) return null;

  const targetUrl = preview.preferredUrl ?? preview.finalUrl;
  // The page picks its own site name, so the real host always stands beside it.
  const showSiteName =
    preview.siteName && preview.siteName.toLowerCase() !== preview.finalDomain;
  const meta = preview.mediaMeta;
  const durationLabel = formatDuration(meta?.durationSeconds);
  const subParts = [
    meta?.authorName,
    meta?.collectionName,
    durationLabel,
  ].filter(Boolean);
  const ctaLabel = meta?.provider ? PROVIDER_CTA[meta.provider] : null;

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.bgTertiary, borderColor: theme.border },
      ]}
    >
      <View style={styles.header}>
        <Text
          numberOfLines={1}
          style={[
            bodyFontStyle(11.5, true),
            styles.flex,
            { color: theme.textSecondary },
          ]}
        >
          {preview.finalDomain}
          {showSiteName ? ` · ${preview.siteName}` : ''}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Hide preview"
          hitSlop={8}
          onPress={() => dismiss(unlockKey)}
        >
          <Icon name="x" size={14} color={theme.textMuted} />
        </Pressable>
      </View>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={preview.title || targetUrl}
        onPress={() => confirmOpenLink(targetUrl, new URL(targetUrl).hostname)}
        style={styles.body}
      >
        {preview.thumbnailDataUri ? (
          <Image
            source={{ uri: preview.thumbnailDataUri }}
            style={styles.thumbnail}
            resizeMode="cover"
            resizeMethod="resize"
          />
        ) : null}
        <Text
          numberOfLines={2}
          style={[bodyFontStyle(13.5, true), { color: theme.linkColor }]}
        >
          {preview.title || preview.finalUrl}
        </Text>
        {subParts.length > 0 ? (
          <Text
            numberOfLines={1}
            style={[bodyFontStyle(11.5), { color: theme.textSecondary }]}
          >
            {subParts.join(' • ')}
          </Text>
        ) : null}
        {preview.description ? (
          <Text
            numberOfLines={3}
            style={[bodyFontStyle(12), { color: theme.textMuted }]}
          >
            {preview.description}
          </Text>
        ) : null}
        {ctaLabel ? (
          <Text style={[bodyFontStyle(12, true), { color: theme.accent }]}>
            {ctaLabel}
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: {
    marginTop: 6,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: 10,
    gap: 6,
    maxWidth: 300,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  body: {
    gap: 4,
  },
  thumbnail: {
    width: '100%',
    height: 140,
    borderRadius: radii.sm,
    marginBottom: 2,
  },
  promptCard: {
    marginTop: 6,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: 10,
    gap: 6,
    maxWidth: 300,
  },
  promptActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  promptBtn: {
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  trustBtn: {
    paddingVertical: 4,
  },
});
