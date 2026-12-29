/**
 * Resolves an identity image URL (avatar, banner, server icon, DM icon) into a
 * React Native `<Image source>` — attaching session headers ONLY for protected
 * same-origin `/api/v1/media/*` routes and returning safe public/data URLs sync.
 */
import { useEffect, useState } from 'react';
import { useSession } from '../../state/session';
import { sanitizeProfileImageUrl } from '../../stores/profileStore';

export interface IdentityImageSource {
  uri: string;
  headers?: Record<string, string>;
}

const sourceCache = new Map<string, IdentityImageSource>();
const MAX_CACHE_ENTRIES = 200;

function cacheSource(key: string, value: IdentityImageSource): void {
  if (sourceCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = sourceCache.keys().next().value;
    if (oldest !== undefined) {
      sourceCache.delete(oldest);
    }
  }
  sourceCache.set(key, value);
}

export function clearIdentityImageSourceCache(): void {
  sourceCache.clear();
}

export function useIdentityImageSource(
  rawUrl?: string | null,
  serverBase?: string | null,
): IdentityImageSource | undefined {
  const api = useSession(s => s.api);
  const origin = serverBase ?? api?.apiOrigin ?? null;
  const safeUri = sanitizeProfileImageUrl(rawUrl, origin);
  const isProtected = Boolean(
    safeUri &&
      api &&
      typeof api.isProtectedIdentityMediaUrl === 'function' &&
      api.isProtectedIdentityMediaUrl(safeUri),
  );
  const cacheKey =
    isProtected && api && safeUri ? `${api.authGeneration}:${safeUri}` : null;

  const [resolved, setResolved] = useState<{
    key: string;
    source: IdentityImageSource;
  } | null>(() => {
    if (!cacheKey) return null;
    const hit = sourceCache.get(cacheKey);
    return hit ? { key: cacheKey, source: hit } : null;
  });

  useEffect(() => {
    if (!isProtected || !cacheKey || !api || !safeUri) {
      return;
    }
    const cached = sourceCache.get(cacheKey);
    if (cached) {
      setResolved({ key: cacheKey, source: cached });
      return;
    }
    let live = true;
    if (typeof api.identityMediaSource !== 'function') {
      return;
    }
    api
      .identityMediaSource(safeUri)
      .then(src => {
        if (!live) return;
        cacheSource(cacheKey, src);
        setResolved({ key: cacheKey, source: src });
      })
      .catch(() => {
        // Leave undefined so Avatar/banner renders its clean fallback.
      });
    return () => {
      live = false;
    };
  }, [api, cacheKey, isProtected, safeUri]);

  if (!safeUri) return undefined;
  if (!isProtected) return { uri: safeUri };
  if (cacheKey && resolved?.key === cacheKey) return resolved.source;
  if (cacheKey) {
    return sourceCache.get(cacheKey);
  }
  return undefined;
}
