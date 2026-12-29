/**
 * Extracts up to LINK_PREVIEW_LIMITS.maxPreviewsPerMessage unique HTTPS URLs
 * outside fenced/inline code blocks and renders LinkPreviewCard entries
 * respecting the 3-layer embed suppression trust model.
 */
import { useMemo } from 'react';
import { parseStrictUri } from '../../core/ssoCallback';
import { useLinkPreviewStore } from '../../stores/linkPreviewStore';
import { LINK_PREVIEW_LIMITS } from '../../utils/linkPreview';
import { evaluateMessageLinkPreview } from '../../utils/messageSanitizer';
import { LinkPreviewCard } from './LinkPreviewCard';

export interface LinkPreviewListProps {
  readonly messageId: string;
  readonly text: string;
  readonly embedsSuppressed?: boolean;
  readonly decryptFailed?: boolean;
}

interface ExtractedUrl {
  readonly url: string;
  readonly hostname: string;
}

function stripCodeSections(text: string): string {
  // Remove fenced ``` blocks and inline `code` spans before scanning for URLs.
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text.startsWith('```', i)) {
      const end = text.indexOf('```', i + 3);
      if (end === -1) break;
      out += ' ';
      i = end + 3;
      continue;
    }
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end === -1) {
        out += text.slice(i);
        break;
      }
      out += ' ';
      i = end + 1;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function trimTrailingPunct(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (ch === '.' || ch === ',' || ch === '!' || ch === '?' || ch === ';') {
      end -= 1;
    } else if (ch === ')') {
      const opens = (raw.slice(0, end).match(/\(/g) ?? []).length;
      const closes = (raw.slice(0, end).match(/\)/g) ?? []).length;
      if (closes > opens) end -= 1;
      else break;
    } else {
      break;
    }
  }
  return raw.slice(0, end);
}

export function extractPreviewUrls(text: string): ExtractedUrl[] {
  if (!text || !text.includes('https://')) return [];
  const cleaned = stripCodeSections(text);
  const seen = new Set<string>();
  const out: ExtractedUrl[] = [];
  let cursor = 0;
  while (out.length < LINK_PREVIEW_LIMITS.maxPreviewsPerMessage) {
    const start = cleaned.indexOf('https://', cursor);
    if (start === -1) break;
    let end = start;
    while (
      end < cleaned.length &&
      end - start <= LINK_PREVIEW_LIMITS.maxUrlLength &&
      !/\s/.test(cleaned[end])
    ) {
      end += 1;
    }
    cursor = end;
    const raw = trimTrailingPunct(cleaned.slice(start, end));
    if (raw.length > LINK_PREVIEW_LIMITS.maxUrlLength || raw.includes('\\')) {
      continue;
    }
    const parsed = parseStrictUri(raw);
    if (parsed?.scheme !== 'https' || !parsed.host || parsed.hasUserinfo) {
      continue;
    }
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push({ url: raw, hostname: parsed.host.toLowerCase() });
  }
  return out;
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
