/**
 * Extracts up to LINK_PREVIEW_LIMITS.maxPreviewsPerMessage unique HTTPS URLs
 * outside fenced/inline code blocks and renders LinkPreviewCard entries
 * respecting the 3-layer embed suppression trust model.
 */
import { useMemo } from 'react';
import { useLinkPreviewStore } from '../../stores/linkPreviewStore';
import { LINK_PREVIEW_LIMITS } from '../../utils/linkPreview';
import { evaluateMessageLinkPreview } from '../../utils/messageSanitizer';
import { LinkPreviewCard } from './LinkPreviewCard';
import { extractMessageLinks, type MessageLink } from './MessageMarkdown';

export interface LinkPreviewListProps {
  readonly messageId: string;
  readonly text: string;
  readonly embedsSuppressed?: boolean;
  readonly decryptFailed?: boolean;
}

/** The first few links that the message text shows as links, without repeats. */
export function extractPreviewUrls(text: string): MessageLink[] {
  const byUrl = new Map(extractMessageLinks(text).map(l => [l.url, l]));
  return [...byUrl.values()].slice(
    0,
    LINK_PREVIEW_LIMITS.maxPreviewsPerMessage,
  );
}

export function LinkPreviewList({
  messageId,
  text,
  embedsSuppressed,
  decryptFailed,
}: Readonly<LinkPreviewListProps>) {
  const policy = useLinkPreviewStore(s => s.policy);
  const onDemandUnlocked = useLinkPreviewStore(s => s.onDemandUnlocked);

  const urls = useMemo(() => {
    if (embedsSuppressed || decryptFailed) return [];
    return extractPreviewUrls(text);
  }, [text, embedsSuppressed, decryptFailed]);

  if (urls.length === 0) return null;

  return (
    <>
      {urls.map(entry => {
        const unlockKey = `${messageId}\u0000${entry.url}`;
        const state = evaluateMessageLinkPreview({
          message: {
            embeds_suppressed: embedsSuppressed,
            decryptFailed,
          },
          hostname: entry.hostname,
          policy,
          isOnDemandUnlocked: onDemandUnlocked.has(unlockKey),
        });
        if (state.kind === 'suppressed') return null;
        return (
          <LinkPreviewCard
            key={entry.url}
            messageId={messageId}
            canonicalUrl={entry.url}
            hostname={entry.hostname}
            mode={state.kind}
            policy={policy}
          />
        );
      })}
    </>
  );
}
