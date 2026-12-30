/**
 * Pure HTML metadata extractor & image magic-byte sniffer for client-side
 * link previews. Ported from Desktop `desktop/src/main/linkPreviewHtml.ts`,
 * plus mobile alternate URL (`<link rel="alternate" media="...">`) support.
 */
import {
  LINK_PREVIEW_LIMITS,
  type LinkPreviewThumbnailMime,
} from './linkPreview';

export interface ParsedLinkMetadata {
  readonly title: string | null;
  readonly description: string | null;
  readonly siteName: string | null;
  readonly imageUrl: string | null;
  readonly durationSeconds: number | null;
  readonly mobileUrl: string | null;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

// eslint-disable-next-line no-control-regex -- intentionally strips ASCII control chars
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;
const COLLAPSE_WS_RE = /\s+/g;

function decodeNumericEntity(raw: string, radix: number): string | null {
  const pattern = radix === 16 ? /^[0-9a-fA-F]+$/ : /^\d+$/;
  if (!pattern.test(raw)) return null;
  const cp = Number.parseInt(raw, radix);
  if (cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
  return String.fromCodePoint(cp);
}

function decodeEntityToken(entity: string): string | null {
  if (entity.startsWith('#x') || entity.startsWith('#X')) {
    return decodeNumericEntity(entity.slice(2), 16);
  }
  if (entity.startsWith('#')) {
    return decodeNumericEntity(entity.slice(1), 10);
  }
  return NAMED_ENTITIES[entity.toLowerCase()] ?? null;
}

export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  let out = '';
  let i = 0;
  while (i < input.length) {
    const amp = input.indexOf('&', i);
    if (amp === -1) {
      out += input.slice(i);
      break;
    }
    out += input.slice(i, amp);
    // Look only where an entity can end, or a page of bare "&" takes quadratic time.
    const entity = input.slice(amp + 1, amp + 13);
    const semi = entity.indexOf(';');
    const decoded =
      semi === -1 ? null : decodeEntityToken(entity.slice(0, semi));
    if (decoded !== null) {
      out += decoded;
      i = amp + semi + 2;
    } else {
      out += '&';
      i = amp + 1;
    }
  }
  return out;
}

function cleanText(raw: string | undefined, maxLen: number): string | null {
  if (!raw) return null;
  const decoded = decodeHtmlEntities(raw)
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(COLLAPSE_WS_RE, ' ')
    .trim();
  if (decoded.length === 0) return null;
  if (decoded.length <= maxLen) return decoded;
  return `${decoded.slice(0, maxLen - 1).trimEnd()}…`;
}

function skipAttrWhitespace(text: string, start: number): number {
  let i = start;
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

function readAttrValue(
  text: string,
  start: number,
): { readonly value: string; readonly next: number } {
  if (start >= text.length) return { value: '', next: start };
  const quote = text[start];
  if (quote === '"' || quote === "'") {
    const endQuote = text.indexOf(quote, start + 1);
    if (endQuote === -1) {
      return { value: text.slice(start + 1), next: text.length };
    }
    return { value: text.slice(start + 1, endQuote), next: endQuote + 1 };
  }
  let end = start;
  while (end < text.length && !/[\s>]/.test(text[end])) end++;
  return { value: text.slice(start, end), next: end };
}

function parseAttributes(tagBody: string): Map<string, string> {
  const attrs = new Map<string, string>();
  let i = 0;
  while (i < tagBody.length) {
    i = skipAttrWhitespace(tagBody, i);
    if (i >= tagBody.length || tagBody[i] === '/' || tagBody[i] === '>') break;
    const nameStart = i;
    while (i < tagBody.length && !/[\s=/>]/.test(tagBody[i])) i++;
    const name = tagBody.slice(nameStart, i).toLowerCase();
    i = skipAttrWhitespace(tagBody, i);
    if (tagBody[i] !== '=') {
      if (name) attrs.set(name, '');
      continue;
    }
    i = skipAttrWhitespace(tagBody, i + 1);
    const { value, next } = readAttrValue(tagBody, i);
    i = next;
    if (name && !attrs.has(name)) attrs.set(name, value);
  }
  return attrs;
}

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

interface MetaAccumulator {
  ogTitle?: string;
  twitterTitle?: string;
  docTitle?: string;
  ogDesc?: string;
  twitterDesc?: string;
  metaDesc?: string;
  ogSiteName?: string;
  ogImageSecure?: string;
  ogImage?: string;
  twitterImage?: string;
  twitterImageSrc?: string;
  musicDuration?: string;
  videoDuration?: string;
  mobileAlternate?: string;
}

const META_KEY_MAP: Readonly<Record<string, keyof MetaAccumulator>> = {
  'og:title': 'ogTitle',
  'twitter:title': 'twitterTitle',
  'og:description': 'ogDesc',
  'twitter:description': 'twitterDesc',
  description: 'metaDesc',
  'og:site_name': 'ogSiteName',
  'og:image:secure_url': 'ogImageSecure',
  'og:image': 'ogImage',
  'twitter:image': 'twitterImage',
  'twitter:image:src': 'twitterImageSrc',
  'music:duration': 'musicDuration',
  'video:duration': 'videoDuration',
};

function recordMetaTag(rawTagBody: string, acc: MetaAccumulator): void {
  const attrs = parseAttributes(rawTagBody);
  const key = (attrs.get('property') ?? attrs.get('name') ?? '')
    .trim()
    .toLowerCase();
  const content = attrs.get('content');
  if (!key || content === undefined) return;
  const field = META_KEY_MAP[key];
  if (field) {
    acc[field] ??= content;
  }
}

function recordLinkTag(rawTagBody: string, acc: MetaAccumulator): void {
  if (acc.mobileAlternate !== undefined) return;
  const attrs = parseAttributes(rawTagBody);
  const rel = (attrs.get('rel') ?? '').trim().toLowerCase();
  if (!rel.split(/\s+/).includes('alternate')) return;
  const media = (attrs.get('media') ?? '').trim().toLowerCase();
  if (!media.includes('max-width') && !media.includes('handheld')) return;
  const href = attrs.get('href');
  if (href) {
    acc.mobileAlternate = href;
  }
}

function resolveImageUrl(
  rawImage: string | undefined,
  baseUrl: string,
): string | null {
  if (!rawImage) return null;
  const trimmedImg = decodeHtmlEntities(rawImage).trim();
  if (
    trimmedImg.length === 0 ||
    trimmedImg.length > LINK_PREVIEW_LIMITS.maxUrlLength
  ) {
    return null;
  }
  try {
    const resolved = new URL(trimmedImg, baseUrl);
    if (resolved.protocol !== 'https:') return null;
    const str = resolved.toString();
    const hashIdx = str.indexOf('#');
    return hashIdx === -1 ? str : str.slice(0, hashIdx);
  } catch {
    return null;
  }
}

/** The host without a leading www, m or mobile label. */
function siteHost(hostname: string): string {
  return hostname.replace(/^(?:www|m|mobile)\./, '');
}

function resolveMobileAlternateUrl(
  rawHref: string | undefined,
  baseUrl: string,
): string | null {
  const resolved = resolveImageUrl(rawHref, baseUrl);
  if (!resolved) return null;
  try {
    const base = new URL(baseUrl);
    const alt = new URL(resolved);
    if (alt.username || alt.password) return null;
    if (alt.port !== '' && alt.port !== '443') return null;
    // Comparing the last two labels would accept another site under co.uk or github.io.
    if (siteHost(alt.hostname) !== siteHost(base.hostname)) {
      return null;
    }
    return alt.toString();
  } catch {
    return null;
  }
}

function skipToClosingTag(
  lowerHtml: string,
  from: number,
  tagName: string,
): number {
  const closeIdx = lowerHtml.indexOf(`</${tagName}`, from);
  if (closeIdx === -1) return lowerHtml.length;
  const closeGt = lowerHtml.indexOf('>', closeIdx);
  return closeGt === -1 ? lowerHtml.length : closeGt + 1;
}

function readTagName(rawTag: string): {
  readonly tagName: string;
  readonly nameEnd: number;
} {
  let nameEnd = rawTag.startsWith('/') ? 1 : 0;
  while (nameEnd < rawTag.length && !/[\s/]/.test(rawTag[nameEnd])) nameEnd++;
  return { tagName: rawTag.slice(0, nameEnd).toLowerCase(), nameEnd };
}

function stepHtmlHeadToken(
  html: string,
  lowerHtml: string,
  lt: number,
  acc: MetaAccumulator,
): number {
  if (html.startsWith('<!--', lt)) {
    const endComment = html.indexOf('-->', lt + 4);
    return endComment === -1 ? html.length : endComment + 3;
  }

  const gt = findTagEnd(html, lt + 1);
  if (gt === -1) return html.length;

  const rawTag = html.slice(lt + 1, gt).trim();
  const next = gt + 1;
  if (!rawTag || rawTag.startsWith('!') || rawTag.startsWith('?')) return next;

  const { tagName, nameEnd } = readTagName(rawTag);
  if (tagName === '/head' || tagName === 'body') return -1;

  if (tagName === 'script' || tagName === 'style') {
    return skipToClosingTag(lowerHtml, next, tagName);
  }
  if (tagName === 'title' && acc.docTitle === undefined) {
    const closeTitle = lowerHtml.indexOf('</title', next);
    if (closeTitle !== -1) {
      acc.docTitle = html.slice(next, closeTitle);
      return skipToClosingTag(lowerHtml, closeTitle, 'title');
    }
    acc.docTitle = ''; // Never closed, so later titles need no search.
    return next;
  }
  if (tagName === 'meta') {
    recordMetaTag(rawTag.slice(nameEnd), acc);
  } else if (tagName === 'link') {
    recordLinkTag(rawTag.slice(nameEnd), acc);
  }
  return next;
}

function parseDurationSeconds(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 86_400) return null;
  return parsed;
}

export function extractHtmlMetadata(
  html: string,
  baseUrl: string,
): ParsedLinkMetadata {
  const acc: MetaAccumulator = {};
  // ASCII only: some letters change length in lower case, which would shift the offsets.
  const lowerHtml = html.replace(/[A-Z]+/g, s => s.toLowerCase());
  let i = 0;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    const next = stepHtmlHeadToken(html, lowerHtml, lt, acc);
    if (next === -1) break;
    i = next;
  }

  return {
    title: cleanText(
      acc.ogTitle ?? acc.twitterTitle ?? acc.docTitle,
      LINK_PREVIEW_LIMITS.maxTitleChars,
    ),
    description: cleanText(
      acc.ogDesc ?? acc.twitterDesc ?? acc.metaDesc,
      LINK_PREVIEW_LIMITS.maxDescriptionChars,
    ),
    siteName: cleanText(acc.ogSiteName, LINK_PREVIEW_LIMITS.maxSiteNameChars),
    imageUrl: resolveImageUrl(
      acc.ogImageSecure ??
        acc.ogImage ??
        acc.twitterImage ??
        acc.twitterImageSrc,
      baseUrl,
    ),
    durationSeconds: parseDurationSeconds(
      acc.musicDuration ?? acc.videoDuration,
    ),
    mobileUrl: resolveMobileAlternateUrl(acc.mobileAlternate, baseUrl),
  };
}

export function sniffImageMagicBytes(
  bytes: Uint8Array,
): LinkPreviewThumbnailMime | null {
  if (bytes.length < 12) return null;

  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }

  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}
