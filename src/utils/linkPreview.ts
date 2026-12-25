// Shared link preview policy & IPC contract (PR 1 of 2, Issue #15).
//
// This module MUST stay 100% import-free (no `node:*`, no npm, no relative imports)
// so `scripts/build-preload.mjs` can inline it into `dist/preload/preload.js` and
// `tests/integration/preload-sandbox-contract.test.ts` remains green.

export const LINK_PREVIEW_FETCH = 'linkPreview:fetch' as const;
export const LINK_PREVIEW_CLEAR_CACHE = 'linkPreview:clearCache' as const;

export type LinkPreviewPolicyMode =
  'deny_all' | 'allow_exceptions' | 'deny_exceptions' | 'allow_all';

export interface LinkPreviewPolicy {
  readonly mode: LinkPreviewPolicyMode;
  readonly allowDomains: readonly string[];
  readonly denyDomains: readonly string[];
  /** Strip sharer-identifying query parameters before fetching previews (default true). */
  readonly stripTrackingParams?: boolean;
}

export const DEFAULT_LINK_PREVIEW_POLICY: LinkPreviewPolicy = Object.freeze({
  mode: 'deny_all',
  allowDomains: Object.freeze([]),
  denyDomains: Object.freeze([]),
  stripTrackingParams: true,
});

export const LINK_PREVIEW_LIMITS = Object.freeze({
  maxDomainsPerList: 200,
  maxDomainLength: 253,
  maxUrlLength: 2048,
  maxPreviewsPerMessage: 3,
  maxTitleChars: 200,
  maxDescriptionChars: 400,
  maxSiteNameChars: 100,
  maxAuthorChars: 120,
  maxHtmlBytes: 256 * 1024,
  maxOembedJsonBytes: 64 * 1024,
  maxThumbnailBytes: 2 * 1024 * 1024,
  maxDirectImageBytes: 4 * 1024 * 1024,
  maxDirectAudioBytes: 8 * 1024 * 1024,
  maxDirectVideoBytes: 12 * 1024 * 1024,
  maxHtmlRedirects: 5,
  maxThumbnailRedirects: 3,
});

export type LinkPreviewTrigger = 'auto' | 'on-demand';

export interface LinkPreviewFetchRequest {
  readonly url: string;
  readonly trigger: LinkPreviewTrigger;
  /** Required when trigger === 'auto'; used by main to re-check redirect hops and thumbnails. */
  readonly policy?: LinkPreviewPolicy;
  /** Whether to strip known tracking query parameters before fetching (default true). */
  readonly stripTrackingParams?: boolean;
}

export type LinkPreviewThumbnailMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

export type LinkPreviewMediaMime =
  | LinkPreviewThumbnailMime
  | 'audio/mpeg'
  | 'audio/mp4'
  | 'audio/ogg'
  | 'audio/wav'
  | 'audio/webm'
  | 'video/mp4'
  | 'video/webm';

export interface LinkPreviewThumbnail {
  readonly bytes: Uint8Array;
  readonly mimeType: LinkPreviewThumbnailMime;
}

export interface LinkPreviewMediaAsset {
  readonly bytes: Uint8Array;
  readonly mimeType: LinkPreviewMediaMime;
  readonly kind: 'image' | 'audio' | 'video';
}

export type LinkPreviewKind = 'link' | 'rich_media' | 'image' | 'audio' | 'video';

export type LinkPreviewProvider = 'youtube' | 'spotify' | 'apple_music' | 'tiktok' | 'instagram';

export type LinkPreviewMediaType =
  | 'video'
  | 'short'
  | 'live'
  | 'track'
  | 'album'
  | 'playlist'
  | 'episode'
  | 'show'
  | 'post'
  | 'reel'
  | 'image'
  | 'audio';

export type LinkPreviewAspectRatio = '16:9' | '9:16' | '1:1' | '4:3';

export interface LinkPreviewMediaMeta {
  readonly provider?: LinkPreviewProvider;
  readonly mediaType?: LinkPreviewMediaType;
  readonly authorName?: string | null;
  readonly collectionName?: string | null;
  readonly durationSeconds?: number | null;
  readonly aspectRatio?: LinkPreviewAspectRatio | null;
}

export interface LinkPreviewData {
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly finalDomain: string;
  readonly title: string | null;
  readonly description: string | null;
  readonly siteName: string | null;
  readonly thumbnail: LinkPreviewThumbnail | null;
  readonly kind?: LinkPreviewKind;
  readonly mediaMeta?: LinkPreviewMediaMeta;
  readonly media?: LinkPreviewMediaAsset | null;
}

export type LinkPreviewErrorReason =
  | 'untrusted_sender'
  | 'not_foreground'
  | 'invalid_url'
  | 'unsupported_scheme'
  | 'blocked_address'
  | 'policy_denied'
  | 'rate_limited'
  | 'busy'
  | 'timeout'
  | 'too_many_redirects'
  | 'unsupported_content'
  | 'no_metadata'
  | 'network_error';

export type LinkPreviewFetchResult =
  | { readonly ok: true; readonly preview: LinkPreviewData }
  | { readonly ok: false; readonly reason: LinkPreviewErrorReason };

const VALID_MODES: ReadonlySet<string> = new Set<LinkPreviewPolicyMode>([
  'deny_all',
  'allow_exceptions',
  'deny_exceptions',
  'allow_all',
]);

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_DOTTED_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const IPV4_SINGLE_INT_RE = /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i;
// eslint-disable-next-line no-control-regex -- intentionally rejects ASCII control characters
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WHITESPACE_RE = /\s/;

const MULTI_LABEL_PUBLIC_SUFFIXES: ReadonlySet<string> = new Set([
  'co.uk',
  'org.uk',
  'gov.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'edu.au',
  'co.jp',
  'co.nz',
  'com.br',
  'com.cn',
  'co.in',
  'com.mx',
  'co.za',
  'com.sg',
  'com.tw',
]);

export function isIpLiteralHost(hostname: string): boolean {
  if (!hostname) return false;
  if (hostname.startsWith('[') && hostname.endsWith(']')) return true;
  if (hostname.includes(':')) return true;
  const bare = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
  if (IPV4_DOTTED_RE.test(bare)) return true;
  if (IPV4_SINGLE_INT_RE.test(bare)) return true;
  return false;
}

function extractHostnameFromUrl(trimmed: string): string | null {
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.origin === 'null') return null;
    return parsed.hostname;
  } catch {
    return null;
  }
}

function extractHostnameFromHostInput(trimmed: string): string | null {
  let candidate = trimmed;
  if (candidate.startsWith('*.')) {
    candidate = candidate.slice(2);
  } else if (candidate.startsWith('.')) {
    candidate = candidate.slice(1);
  }
  while (candidate.endsWith('.')) {
    candidate = candidate.slice(0, -1);
  }
  if (candidate.length === 0 || /[/?#@\\:]/.test(candidate)) {
    return null;
  }
  if (isIpLiteralHost(candidate)) return null;
  try {
    const parsed = new URL(`https://${candidate}`);
    if (parsed.username || parsed.password || parsed.port !== '') return null;
    return parsed.hostname;
  } catch {
    return null;
  }
}

export function normalizeDomainEntry(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || CONTROL_CHAR_RE.test(trimmed) || WHITESPACE_RE.test(trimmed)) {
    return null;
  }

  let hostname = /^https?:\/\//i.test(trimmed)
    ? extractHostnameFromUrl(trimmed)
    : extractHostnameFromHostInput(trimmed);
  if (!hostname) return null;

  while (hostname.endsWith('.')) {
    hostname = hostname.slice(0, -1);
  }

  if (
    hostname.length === 0 ||
    hostname.length > LINK_PREVIEW_LIMITS.maxDomainLength ||
    isIpLiteralHost(hostname) ||
    !hostname.includes('.')
  ) {
    return null;
  }

  if (!hostname.split('.').every((label) => DNS_LABEL_RE.test(label))) {
    return null;
  }

  return MULTI_LABEL_PUBLIC_SUFFIXES.has(hostname) ? null : hostname;
}

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function normalizeDomainList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const normalized = normalizeDomainEntry(item);
    if (normalized) {
      seen.add(normalized);
    }
  }
  return Array.from(seen).sort(compareAscii).slice(0, LINK_PREVIEW_LIMITS.maxDomainsPerList);
}

export function sanitizeLinkPreviewPolicy(raw: unknown): LinkPreviewPolicy {
  if (typeof raw !== 'object' || raw === null) {
    return DEFAULT_LINK_PREVIEW_POLICY;
  }
  const obj = raw as Record<string, unknown>;
  let mode: LinkPreviewPolicyMode = 'deny_all';
  if (typeof obj.mode === 'string' && VALID_MODES.has(obj.mode)) {
    mode = obj.mode as LinkPreviewPolicyMode;
  }
  return {
    mode,
    allowDomains: normalizeDomainList(obj.allowDomains),
    denyDomains: normalizeDomainList(obj.denyDomains),
    stripTrackingParams:
      typeof obj.stripTrackingParams === 'boolean' ? obj.stripTrackingParams : true,
  };
}

const TRACKING_QUERY_PARAMS: ReadonlySet<string> = new Set([
  'si',
  'igsh',
  'igshid',
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'dclid',
  'msclkid',
  'mc_eid',
  'mc_cid',
  'yclid',
  'twclid',
  'ttclid',
  's_cid',
  'feature',
  'pp',
  '_t',
  '_r',
  'is_from_webapp',
  'sender_device',
  'sender_web_id',
  'share_id',
  'spm',
  'ref_src',
  'ref_url',
]);

export function stripUrlTrackingParams(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const keysToDelete: string[] = [];
    for (const key of parsed.searchParams.keys()) {
      const lower = key.toLowerCase();
      if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) {
        keysToDelete.push(key);
      }
    }
    if (keysToDelete.length === 0) return rawUrl;
    for (const key of keysToDelete) {
      parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function domainMatchesRule(hostname: string, rule: string): boolean {
  if (!hostname || !rule) return false;
  return hostname === rule || hostname.endsWith(`.${rule}`);
}

export function evaluateLinkPreviewPolicy(
  hostname: string,
  policy: LinkPreviewPolicy
): 'allow' | 'deny' {
  const normalizedHost = normalizeDomainEntry(hostname);
  if (!normalizedHost) return 'deny';

  switch (policy.mode) {
    case 'deny_all':
      return 'deny';
    case 'allow_exceptions':
      return policy.allowDomains.some((rule) => domainMatchesRule(normalizedHost, rule))
        ? 'allow'
        : 'deny';
    case 'deny_exceptions':
      return policy.denyDomains.some((rule) => domainMatchesRule(normalizedHost, rule))
        ? 'deny'
        : 'allow';
    case 'allow_all':
      return 'allow';
  }
}

export function deriveTrustDomain(hostname: string): string | null {
  const normalized = normalizeDomainEntry(hostname);
  if (!normalized) return null;
  if (normalized.startsWith('www.')) {
    const stripped = normalizeDomainEntry(normalized.slice(4));
    if (stripped) return stripped;
  }
  return normalized;
}

export function applyTrustDomainToPolicy(
  policy: LinkPreviewPolicy,
  rawHostname: string
):
  | { readonly policy: LinkPreviewPolicy; readonly domain: string }
  | { readonly error: 'invalid_domain' | 'list_full' } {
  const domain = deriveTrustDomain(rawHostname);
  if (!domain) {
    return { error: 'invalid_domain' };
  }

  switch (policy.mode) {
    case 'deny_all': {
      if (
        !policy.allowDomains.includes(domain) &&
        policy.allowDomains.length >= LINK_PREVIEW_LIMITS.maxDomainsPerList
      ) {
        return { error: 'list_full' };
      }
      return {
        domain,
        policy: {
          mode: 'allow_exceptions',
          allowDomains: normalizeDomainList([...policy.allowDomains, domain]),
          denyDomains: policy.denyDomains,
          ...(policy.stripTrackingParams !== undefined
            ? { stripTrackingParams: policy.stripTrackingParams }
            : {}),
        },
      };
    }
    case 'allow_exceptions': {
      if (policy.allowDomains.includes(domain)) {
        return { domain, policy };
      }
      if (policy.allowDomains.length >= LINK_PREVIEW_LIMITS.maxDomainsPerList) {
        return { error: 'list_full' };
      }
      return {
        domain,
        policy: {
          ...policy,
          allowDomains: normalizeDomainList([...policy.allowDomains, domain]),
        },
      };
    }
    case 'deny_exceptions':
      return {
        domain,
        policy: {
          ...policy,
          denyDomains: policy.denyDomains.filter((rule) => !domainMatchesRule(domain, rule)),
        },
      };
    case 'allow_all':
      return { domain, policy };
  }
}

export function deriveCoarseAllowEmbeddedContent(policy: LinkPreviewPolicy): boolean {
  return (
    policy.mode === 'allow_all' ||
    policy.mode === 'deny_exceptions' ||
    (policy.mode === 'allow_exceptions' && policy.allowDomains.length > 0)
  );
}
