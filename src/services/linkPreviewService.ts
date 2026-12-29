/**
 * Client-side, zero-knowledge E2EE link preview fetcher for Mobile.
 *
 * Fetches directly from the device via native `fetchLinkPreviewHop` (Tier 1/2
 * egress IP blocking, no cookies/cache, manual redirect loop with policy
 * re-check on every hop). Sends mobile client hint headers so sites can serve
 * mobile-friendly pages and metadata.
 */
import { Platform } from 'react-native';
import {
  fetchLinkPreviewHop,
  type LinkPreviewHopResponse,
} from '../ConcordCrypto';
import {
  LINK_PREVIEW_LIMITS,
  evaluateLinkPreviewPolicy,
  isIpLiteralHost,
  normalizeDomainEntry,
  stripUrlTrackingParams,
  type LinkPreviewData,
  type LinkPreviewErrorReason,
  type LinkPreviewPolicy,
  type LinkPreviewTrigger,
} from '../utils/linkPreview';
import {
  extractHtmlMetadata,
  sniffImageMagicBytes,
} from '../utils/linkPreviewHtml';
import {
  cleanInstagramMetadata,
  matchMediaProvider,
  parseItunesLookupPayload,
  parseOembedPayload,
} from '../utils/linkPreviewProviders';

export interface MobileLinkPreviewData extends LinkPreviewData {
  /** Mobile-friendly alternate URL advertised by the page (same registrable domain). */
  readonly preferredUrl?: string;
  /** Data URI thumbnail ready for React Native `<Image source={{ uri }} />`. */
  readonly thumbnailDataUri?: string | null;
}

export type MobileLinkPreviewResult =
  | { readonly ok: true; readonly preview: MobileLinkPreviewData }
  | { readonly ok: false; readonly reason: LinkPreviewErrorReason };

const MAX_CONCURRENT = 2;
const ALLOWED_HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);

const B64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\r\n\s]/g, '');
  if (!clean) return new Uint8Array(0);
  const len = clean.length;
  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;
  const out = new Uint8Array(Math.floor((len * 3) / 4) - pad);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_CHARS.indexOf(clean[i]);
    const b = B64_CHARS.indexOf(clean[i + 1]);
    const c = B64_CHARS.indexOf(clean[i + 2]);
    const d = B64_CHARS.indexOf(clean[i + 3]);
    const n = (a << 18) | (b << 12) | ((c & 63) << 6) | (d & 63); // eslint-disable-line no-bitwise
    if (p < out.length) out[p++] = (n >> 16) & 0xff; // eslint-disable-line no-bitwise
    if (p < out.length) out[p++] = (n >> 8) & 0xff; // eslint-disable-line no-bitwise
    if (p < out.length) out[p++] = n & 0xff; // eslint-disable-line no-bitwise
  }
  return out;
}

function decodeUtf8(bytes: Uint8Array): string {
  const TD = (
    globalThis as {
      TextDecoder?: new (
        label?: string,
        opts?: { fatal?: boolean },
      ) => { decode(input: Uint8Array): string };
    }
  ).TextDecoder;
  if (typeof TD === 'function') {
    try {
      return new TD('utf-8', { fatal: false }).decode(bytes);
    } catch {
      // Fallback below.
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

export function buildMobilePreviewHeaders(
  accept: string,
): Record<string, string> {
  const isAndroid = Platform.OS === 'android';
  const userAgent = isAndroid
    ? 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 ConcordVoiceLinkPreview/1.0'
    : 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1 ConcordVoiceLinkPreview/1.0';
  return {
    Accept: accept,
    'Accept-Encoding': 'identity',
    'Accept-Language': 'en-US,en;q=0.5',
    'User-Agent': userAgent,
    'Sec-CH-UA-Mobile': '?1',
    'Sec-CH-UA-Platform': isAndroid ? '"Android"' : '"iOS"',
  };
}

function mapNativeError(err: unknown): LinkPreviewErrorReason {
  const code = (err as { code?: unknown } | null)?.code;
  switch (code) {
    case 'E_CONCORD_PREVIEW_INVALID_URL':
      return 'invalid_url';
    case 'E_CONCORD_PREVIEW_UNSUPPORTED_SCHEME':
      return 'unsupported_scheme';
    case 'E_CONCORD_PREVIEW_BLOCKED_ADDRESS':
      return 'blocked_address';
    case 'E_CONCORD_PREVIEW_TIMEOUT':
      return 'timeout';
    default:
      return 'network_error';
  }
}

function validateUrl(raw: string): { url: URL; domain: string } | null {
  if (!raw || raw.length > LINK_PREVIEW_LIMITS.maxUrlLength) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return null;
  }
  if (parsed.port !== '' && parsed.port !== '443') return null;
  const hashIdx = raw.indexOf('#');
  const cleanUrl = hashIdx === -1 ? raw : raw.slice(0, hashIdx);
  if (isIpLiteralHost(parsed.hostname)) return null;
  const domain = normalizeDomainEntry(parsed.hostname);
  if (!domain) return null;
  return { url: new URL(cleanUrl), domain };
}

function isRedirect(status: number): boolean {
  return (
    status === 301 ||
    status === 302 ||
    status === 303 ||
    status === 307 ||
    status === 308
  );
}

function parseMime(contentType: string): string {
  return contentType.split(';')[0].trim().toLowerCase();
}

export interface LinkPreviewHopFn {
  (
    url: string,
    headers: Record<string, string>,
    maxBytes: number,
  ): Promise<LinkPreviewHopResponse>;
}

async function fetchWithRedirects(
  initialUrl: string,
  accept: string,
  maxBytes: number,
  maxRedirects: number,
  policyGate: ((domain: string) => boolean) | null,
  hopFn: LinkPreviewHopFn,
): Promise<{
  resp: LinkPreviewHopResponse;
  finalUrl: string;
  finalDomain: string;
}> {
  const start = validateUrl(initialUrl);
  if (!start) {
    throw Object.assign(new Error('invalid'), { reason: 'invalid_url' });
  }
  let current = start.url;
  let currentDomain = start.domain;
  if (policyGate && !policyGate(currentDomain)) {
    throw Object.assign(new Error('denied'), { reason: 'policy_denied' });
  }
  const headers = buildMobilePreviewHeaders(accept);
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const resp = await hopFn(current.toString(), headers, maxBytes);
    if (!isRedirect(resp.status)) {
      return { resp, finalUrl: current.toString(), finalDomain: currentDomain };
    }
    if (!resp.location || hop >= maxRedirects) {
      throw Object.assign(new Error('redirects'), {
        reason: 'too_many_redirects',
      });
    }
    let nextRaw: string;
    try {
      nextRaw = new URL(resp.location, current).toString();
    } catch {
      throw Object.assign(new Error('invalid'), { reason: 'invalid_url' });
    }
    const next = validateUrl(nextRaw);
    if (!next) {
      throw Object.assign(new Error('blocked'), { reason: 'blocked_address' });
    }
    if (policyGate && !policyGate(next.domain)) {
      throw Object.assign(new Error('denied'), { reason: 'policy_denied' });
    }
    current = next.url;
    currentDomain = next.domain;
  }
  throw Object.assign(new Error('redirects'), { reason: 'too_many_redirects' });
}

async function fetchThumbnailDataUri(
  thumbnailUrl: string,
  policyGate: ((domain: string) => boolean) | null,
  hopFn: LinkPreviewHopFn,
): Promise<string | null> {
  try {
    const { resp } = await fetchWithRedirects(
      thumbnailUrl,
      'image/png,image/jpeg,image/webp,image/gif',
      LINK_PREVIEW_LIMITS.maxThumbnailBytes,
      LINK_PREVIEW_LIMITS.maxThumbnailRedirects,
      policyGate,
      hopFn,
    );
    if (resp.status < 200 || resp.status >= 300 || resp.truncated) return null;
    const bytes = base64ToBytes(resp.bodyBase64);
    const sniffed = sniffImageMagicBytes(bytes);
    if (!sniffed) return null;
    return `data:${sniffed};base64,${resp.bodyBase64}`;
  } catch {
    return null;
  }
}

let activeCount = 0;
const waiters: Array<() => void> = [];
const inflight = new Map<string, Promise<MobileLinkPreviewResult>>();

async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeCount >= MAX_CONCURRENT) {
    await new Promise<void>(resolve => waiters.push(resolve));
  }
  activeCount += 1;
  try {
    return await fn();
  } finally {
    activeCount -= 1;
    const next = waiters.shift();
    if (next) next();
  }
}

async function fetchProviderPreview(
  requestedUrl: string,
  finalUrl: string,
  finalDomain: string,
  providerUrl: string,
  isItunes: boolean,
  siteName: string,
  provider: NonNullable<ReturnType<typeof matchMediaProvider>>,
  policyGate: ((domain: string) => boolean) | null,
  hopFn: LinkPreviewHopFn,
): Promise<MobileLinkPreviewData | null> {
  try {
    const { resp } = await fetchWithRedirects(
      providerUrl,
      'application/json',
      LINK_PREVIEW_LIMITS.maxOembedJsonBytes,
      2,
      null,
      hopFn,
    );
    if (resp.status < 200 || resp.status >= 300) return null;
    const parsedJson: unknown = JSON.parse(
      decodeUtf8(base64ToBytes(resp.bodyBase64)),
    );
    const payload = isItunes
      ? parseItunesLookupPayload(parsedJson, provider.itunesTargetId)
      : parseOembedPayload(parsedJson, siteName);
    if (!payload) return null;
    const thumbnailDataUri = payload.thumbnailUrl
      ? await fetchThumbnailDataUri(payload.thumbnailUrl, policyGate, hopFn)
      : null;
    return {
      requestedUrl,
      finalUrl,
      finalDomain,
      title: payload.title,
      description: null,
      siteName: payload.siteName,
      thumbnail: null,
      thumbnailDataUri,
      kind: 'rich_media',
      mediaMeta: {
        provider: provider.provider,
        mediaType: provider.mediaType,
        authorName: payload.authorName,
        collectionName: payload.collectionName,
        durationSeconds: payload.durationSeconds,
        aspectRatio: provider.aspectRatio,
      },
    };
  } catch {
    return null;
  }
}

export async function fetchMobileLinkPreview(input: {
  url: string;
  trigger: LinkPreviewTrigger;
  policy: LinkPreviewPolicy;
  hopFn?: LinkPreviewHopFn;
}): Promise<MobileLinkPreviewResult> {
  const hopFn = input.hopFn ?? fetchLinkPreviewHop;
  const shouldStrip = input.policy.stripTrackingParams !== false;
  const targetUrl = shouldStrip ? stripUrlTrackingParams(input.url) : input.url;

  const validated = validateUrl(targetUrl);
  if (!validated) {
    return { ok: false, reason: 'invalid_url' };
  }

  const cacheKey = `${input.trigger}:${targetUrl}`;
  const existing = inflight.get(cacheKey);
  if (existing && !input.hopFn) return existing;

  const policyGate =
    input.trigger === 'auto'
      ? (domain: string) =>
          evaluateLinkPreviewPolicy(domain, input.policy) === 'allow'
      : null;

  const work = withSlot<MobileLinkPreviewResult>(async () => {
    try {
      const matched = matchMediaProvider(validated.url);
      if (matched?.itunesLookupUrl) {
        const rich = await fetchProviderPreview(
          input.url,
          targetUrl,
          validated.domain,
          matched.itunesLookupUrl,
          true,
          matched.siteName,
          matched,
          policyGate,
          hopFn,
        );
        if (rich) return { ok: true, preview: rich };
      } else if (matched?.oembedUrl) {
        const rich = await fetchProviderPreview(
          input.url,
          targetUrl,
          validated.domain,
          matched.oembedUrl,
          false,
          matched.siteName,
          matched,
          policyGate,
          hopFn,
        );
        if (rich) return { ok: true, preview: rich };
      }

      const { resp, finalUrl, finalDomain } = await fetchWithRedirects(
        targetUrl,
        'text/html,application/xhtml+xml;q=0.9',
        LINK_PREVIEW_LIMITS.maxHtmlBytes,
        LINK_PREVIEW_LIMITS.maxHtmlRedirects,
        policyGate,
        hopFn,
      );
      if (resp.status < 200 || resp.status >= 300) {
        return { ok: false, reason: 'network_error' };
      }
      const mime = parseMime(resp.contentType);
      if (!ALLOWED_HTML_TYPES.has(mime)) {
        return { ok: false, reason: 'unsupported_content' };
      }
      const html = decodeUtf8(base64ToBytes(resp.bodyBase64));
      const meta = extractHtmlMetadata(html, finalUrl);

      let title = meta.title;
      let description = meta.description;
      let authorName: string | null = null;
      if (matched?.provider === 'instagram') {
        const cleaned = cleanInstagramMetadata(meta, matched.mediaType);
        title = cleaned.title;
        description = cleaned.description;
        authorName = cleaned.authorName;
      }

      if (!title && !description && !meta.imageUrl) {
        return { ok: false, reason: 'no_metadata' };
      }

      const thumbnailDataUri = meta.imageUrl
        ? await fetchThumbnailDataUri(meta.imageUrl, policyGate, hopFn)
        : null;

      return {
        ok: true,
        preview: {
          requestedUrl: input.url,
          finalUrl,
          finalDomain,
          title,
          description,
          siteName: meta.siteName ?? matched?.siteName ?? finalDomain,
          thumbnail: null,
          thumbnailDataUri,
          preferredUrl: meta.mobileUrl ?? undefined,
          kind: matched ? 'rich_media' : 'link',
          ...(matched
            ? {
                mediaMeta: {
                  provider: matched.provider,
                  mediaType: matched.mediaType,
                  authorName,
                  durationSeconds: meta.durationSeconds,
                  aspectRatio: matched.aspectRatio,
                },
              }
            : {}),
        },
      };
    } catch (err) {
      const explicit = (err as { reason?: LinkPreviewErrorReason } | null)
        ?.reason;
      if (explicit) return { ok: false, reason: explicit };
      return { ok: false, reason: mapNativeError(err) };
    }
  });

  if (!input.hopFn) {
    inflight.set(cacheKey, work);
    work.finally(() => inflight.delete(cacheKey)).catch(() => {});
  }
  return work;
}
