/**
 * Rich media provider matchers & payload parsers for client-side link previews.
 * Ported from Desktop `desktop/src/main/linkPreviewProviders.ts`.
 */
import {
  LINK_PREVIEW_LIMITS,
  type LinkPreviewAspectRatio,
  type LinkPreviewMediaType,
  type LinkPreviewProvider,
} from './linkPreview';
import type { ParsedLinkMetadata } from './linkPreviewHtml';

export interface MatchedMediaProvider {
  readonly provider: LinkPreviewProvider;
  readonly siteName: string;
  readonly mediaType: LinkPreviewMediaType;
  readonly aspectRatio: LinkPreviewAspectRatio;
  readonly oembedUrl?: string;
  readonly itunesLookupUrl?: string;
  readonly itunesTargetId?: string;
  readonly prefersHtmlAudio?: boolean;
}

export interface ParsedProviderPayload {
  readonly title: string | null;
  readonly authorName: string | null;
  readonly collectionName: string | null;
  readonly siteName: string | null;
  readonly durationSeconds: number | null;
  readonly thumbnailUrl: string | null;
  readonly audioPreviewUrl: string | null;
}

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SPOTIFY_TYPE_RE =
  /^(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show)\/([A-Za-z0-9]+)/;
const APPLE_PATH_RE =
  /^\/([a-z]{2})\/(album|song|playlist|music-video)\/[^/]+\/(?:id)?(\d+)/i;
const INSTAGRAM_PATH_RE = /^\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/;
const INSTAGRAM_HANDLE_RE = /\(@([^()]+)\)\s+on Instagram:/i;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);
const APPLE_ARTWORK_SIZE_RE = /\/\d+x\d+bb\.[a-z]+$/i;
const WS_RE = /\s+/g;

function sanitizeText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(WS_RE, ' ').trim();
  if (cleaned.length === 0) return null;
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function sanitizeHttpsUrl(raw: unknown): string | null {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > LINK_PREVIEW_LIMITS.maxUrlLength
  ) {
    return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return null;
    }
    if (parsed.port !== '' && parsed.port !== '443') return null;
    const str = parsed.toString();
    const hashIdx = str.indexOf('#');
    return hashIdx === -1 ? str : str.slice(0, hashIdx);
  } catch {
    return null;
  }
}

function extractYouTubeTarget(
  url: URL,
  host: string,
): {
  readonly videoId: string;
  readonly mediaType: LinkPreviewMediaType;
  readonly aspectRatio: LinkPreviewAspectRatio;
} | null {
  if (host === 'youtu.be') {
    const seg = url.pathname.replace(/^\/+/, '').split('/')[0] ?? '';
    return YOUTUBE_ID_RE.test(seg)
      ? { videoId: seg, mediaType: 'video', aspectRatio: '16:9' }
      : null;
  }
  if (url.pathname === '/watch') {
    const v = url.searchParams.get('v') ?? '';
    return YOUTUBE_ID_RE.test(v)
      ? { videoId: v, mediaType: 'video', aspectRatio: '16:9' }
      : null;
  }
  const parts = url.pathname.replace(/^\/+/, '').split('/');
  const kind = parts[0];
  const candidate = parts[1];
  if (!candidate || !YOUTUBE_ID_RE.test(candidate)) return null;
  if (kind === 'shorts') {
    return { videoId: candidate, mediaType: 'short', aspectRatio: '9:16' };
  }
  if (kind === 'live') {
    return { videoId: candidate, mediaType: 'live', aspectRatio: '16:9' };
  }
  if (kind === 'embed') {
    return { videoId: candidate, mediaType: 'video', aspectRatio: '16:9' };
  }
  return null;
}

function matchYouTube(url: URL, host: string): MatchedMediaProvider | null {
  if (!YOUTUBE_HOSTS.has(host) && host !== 'youtu.be') return null;
  const target = extractYouTubeTarget(url, host);
  if (!target) return null;
  const canonicalWatch = `https://www.youtube.com/watch?v=${target.videoId}`;
  return {
    provider: 'youtube',
    siteName: host === 'music.youtube.com' ? 'YouTube Music' : 'YouTube',
    mediaType: target.mediaType,
    aspectRatio: target.aspectRatio,
    oembedUrl: `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalWatch)}&format=json`,
  };
}

function matchSpotify(url: URL, host: string): MatchedMediaProvider | null {
  if (host !== 'open.spotify.com') return null;
  const match = SPOTIFY_TYPE_RE.exec(url.pathname.replace(/^\/+/, ''));
  if (!match) return null;
  const rawType = match[1] as
    | 'track'
    | 'album'
    | 'playlist'
    | 'episode'
    | 'show';
  const id = match[2];
  const canonical = `https://open.spotify.com/${rawType}/${id}`;
  return {
    provider: 'spotify',
    siteName: 'Spotify',
    mediaType: rawType,
    aspectRatio: '1:1',
    oembedUrl: `https://open.spotify.com/oembed?url=${encodeURIComponent(canonical)}`,
    prefersHtmlAudio: true,
  };
}

function matchAppleMusic(url: URL, host: string): MatchedMediaProvider | null {
  if (host !== 'music.apple.com') return null;
  const match = APPLE_PATH_RE.exec(url.pathname);
  if (!match) return null;
  const country = match[1].toLowerCase();
  const kind = match[2].toLowerCase();
  const pathId = match[3];
  const trackParam = url.searchParams.get('i');
  const lookupId =
    trackParam && /^\d+$/.test(trackParam) ? trackParam : pathId;

  let mediaType: LinkPreviewMediaType = 'album';
  let aspectRatio: LinkPreviewAspectRatio = '1:1';
  if (kind === 'song' || (trackParam && /^\d+$/.test(trackParam))) {
    mediaType = 'track';
  } else if (kind === 'playlist') {
    mediaType = 'playlist';
  } else if (kind === 'music-video') {
    mediaType = 'video';
    aspectRatio = '16:9';
  }

  return {
    provider: 'apple_music',
    siteName: 'Apple Music',
    mediaType,
    aspectRatio,
    itunesLookupUrl: `https://itunes.apple.com/lookup?id=${lookupId}&country=${country}`,
    itunesTargetId: lookupId,
  };
}

function matchTikTok(url: URL, host: string): MatchedMediaProvider | null {
  const isTikTok =
    host === 'tiktok.com' ||
    host === 'www.tiktok.com' ||
    host === 'm.tiktok.com' ||
    host === 'vm.tiktok.com' ||
    host === 'vt.tiktok.com';
  if (!isTikTok || url.pathname === '/') return null;

  const isStandardVideo =
    (host === 'tiktok.com' ||
      host === 'www.tiktok.com' ||
      host === 'm.tiktok.com') &&
    /^\/@[^/]+\/video\/\d+/.test(url.pathname);

  return {
    provider: 'tiktok',
    siteName: 'TikTok',
    mediaType: 'short',
    aspectRatio: '9:16',
    ...(isStandardVideo
      ? {
          oembedUrl: `https://www.tiktok.com/oembed?url=${encodeURIComponent(url.origin + url.pathname)}`,
        }
      : {}),
  };
}

function matchInstagram(url: URL, host: string): MatchedMediaProvider | null {
  if (
    host !== 'instagram.com' &&
    host !== 'www.instagram.com' &&
    host !== 'instagr.am'
  ) {
    return null;
  }
  const match = INSTAGRAM_PATH_RE.exec(url.pathname);
  if (!match) return null;
  const kind = match[1].toLowerCase();
  const isReel = kind === 'reel' || kind === 'reels' || kind === 'tv';
  return {
    provider: 'instagram',
    siteName: 'Instagram',
    mediaType: isReel ? 'reel' : 'post',
    aspectRatio: isReel ? '9:16' : '1:1',
  };
}

export function matchMediaProvider(url: URL): MatchedMediaProvider | null {
  const host = url.hostname.toLowerCase();
  return (
    matchYouTube(url, host) ??
    matchSpotify(url, host) ??
    matchAppleMusic(url, host) ??
    matchTikTok(url, host) ??
    matchInstagram(url, host)
  );
}

export function parseOembedPayload(
  raw: unknown,
  fallbackSiteName: string,
): ParsedProviderPayload | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const title = sanitizeText(obj.title, LINK_PREVIEW_LIMITS.maxTitleChars);
  const authorName = sanitizeText(
    obj.author_name,
    LINK_PREVIEW_LIMITS.maxAuthorChars,
  );
  const siteName =
    sanitizeText(obj.provider_name, LINK_PREVIEW_LIMITS.maxSiteNameChars) ??
    fallbackSiteName;
  const thumbnailUrl = sanitizeHttpsUrl(obj.thumbnail_url);

  if (!title && !authorName && !thumbnailUrl) return null;
  return {
    title,
    authorName,
    collectionName: null,
    siteName,
    durationSeconds: null,
    thumbnailUrl,
    audioPreviewUrl: null,
  };
}

function upgradeAppleArtworkUrl(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.hostname.endsWith('.mzstatic.com')) return rawUrl;
    const nextPath = parsed.pathname.replace(
      APPLE_ARTWORK_SIZE_RE,
      '/600x600bb.jpg',
    );
    return `${parsed.origin}${nextPath}${parsed.search}`;
  } catch {
    return rawUrl;
  }
}

export function parseItunesLookupPayload(
  raw: unknown,
  targetId?: string,
): ParsedProviderPayload | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const results = (raw as { results?: unknown }).results;
  if (!Array.isArray(results) || results.length === 0) return null;

  const picked =
    (targetId
      ? results.find(item => {
          if (typeof item !== 'object' || item === null) return false;
          const trackId = (item as { trackId?: unknown }).trackId;
          return (
            (typeof trackId === 'number' || typeof trackId === 'string') &&
            String(trackId) === targetId
          );
        })
      : undefined) ?? results[0];
  if (typeof picked !== 'object' || picked === null) return null;

  const entry = picked as Record<string, unknown>;
  const title = sanitizeText(
    entry.trackName ?? entry.collectionName,
    LINK_PREVIEW_LIMITS.maxTitleChars,
  );
  const authorName = sanitizeText(
    entry.artistName,
    LINK_PREVIEW_LIMITS.maxAuthorChars,
  );
  const collectionName = sanitizeText(
    entry.collectionName,
    LINK_PREVIEW_LIMITS.maxAuthorChars,
  );
  const rawArt = sanitizeHttpsUrl(entry.artworkUrl100 ?? entry.artworkUrl60);
  const thumbnailUrl = upgradeAppleArtworkUrl(rawArt);
  const audioPreviewUrl = sanitizeHttpsUrl(entry.previewUrl);
  const millis =
    typeof entry.trackTimeMillis === 'number' ? entry.trackTimeMillis : 0;
  const durationSeconds =
    Number.isFinite(millis) && millis > 0 ? Math.round(millis / 1000) : null;

  if (!title && !authorName && !thumbnailUrl) return null;
  return {
    title,
    authorName,
    collectionName: collectionName !== title ? collectionName : null,
    siteName: 'Apple Music',
    durationSeconds,
    thumbnailUrl,
    audioPreviewUrl,
  };
}

function parseInstagramTitle(
  rawTitle: string,
): { readonly handle: string; readonly caption: string } | null {
  const match = INSTAGRAM_HANDLE_RE.exec(rawTitle);
  if (!match) return null;
  let caption = rawTitle.slice(match.index + match[0].length).trim();
  if (caption.startsWith('"') || caption.startsWith('“')) {
    caption = caption.slice(1);
  }
  if (caption.endsWith('"') || caption.endsWith('”')) {
    caption = caption.slice(0, -1);
  }
  return { handle: match[1], caption };
}

export function cleanInstagramMetadata(
  meta: ParsedLinkMetadata,
  mediaType: LinkPreviewMediaType,
): {
  readonly title: string | null;
  readonly description: string | null;
  readonly authorName: string | null;
} {
  const rawTitle = meta.title ?? '';
  const isLoginWall =
    /^log\s*in\s*[•·-]\s*instagram$/i.test(rawTitle) ||
    (/^instagram$/i.test(rawTitle) && !meta.description && !meta.imageUrl);
  if (isLoginWall) {
    return {
      title: mediaType === 'reel' ? 'Instagram Reel' : 'Instagram Post',
      description: null,
      authorName: null,
    };
  }

  const parsed = parseInstagramTitle(rawTitle);
  if (parsed) {
    const author = sanitizeText(
      `@${parsed.handle}`,
      LINK_PREVIEW_LIMITS.maxAuthorChars,
    );
    const caption = sanitizeText(
      parsed.caption,
      LINK_PREVIEW_LIMITS.maxTitleChars,
    );
    return {
      title:
        caption ?? (mediaType === 'reel' ? 'Instagram Reel' : 'Instagram Post'),
      description: meta.description,
      authorName: author,
    };
  }

  return {
    title: meta.title,
    description: meta.description,
    authorName: null,
  };
}
