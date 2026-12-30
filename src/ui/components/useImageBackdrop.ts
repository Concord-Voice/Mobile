/**
 * Cached hook that samples an image's pixels natively and returns a
 * WCAG-contrasting neutral backdrop (`#f0f2f5` or `#1a1d24`) for transparent
 * images, `'transparent'` for opaque images, or `null` while loading/unknown.
 */
import { useEffect, useState } from 'react';
import { sampleImagePixels } from '../../ConcordCrypto';
import { analyzeRgbaBuffer, type NeutralBackdrop } from '../../utils/colorMath';

export type ImageBackdropValue = NeutralBackdrop | 'transparent' | null;

const MAX_CACHE_ENTRIES = 256;
const backdropCache = new Map<string, NeutralBackdrop | 'transparent'>();
const inflight = new Map<string, Promise<NeutralBackdrop | 'transparent'>>();

function cacheSet(key: string, value: NeutralBackdrop | 'transparent'): void {
  // A data: URL is the whole image, so it is not kept as a key.
  if (key.startsWith('data:')) return;
  if (backdropCache.has(key)) {
    backdropCache.delete(key);
  } else if (backdropCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = backdropCache.keys().next().value;
    if (oldest !== undefined) {
      backdropCache.delete(oldest);
    }
  }
  backdropCache.set(key, value);
}

function resolveBackdrop(
  uri: string,
  headers?: Record<string, string>,
): Promise<NeutralBackdrop | 'transparent'> {
  const existing = inflight.get(uri);
  if (existing) return existing;

  const task = sampleImagePixels(uri, headers)
    .then(
      pixels =>
        (pixels && analyzeRgbaBuffer(pixels)) || ('transparent' as const),
    )
    .catch(() => 'transparent' as const)
    .finally(() => {
      inflight.delete(uri);
    });

  inflight.set(uri, task);
  return task;
}

/** Called by resetAllStores(). */
export function clearImageBackdropCache(): void {
  backdropCache.clear();
  inflight.clear();
}

export function useImageBackdrop(
  source?: { uri: string; headers?: Record<string, string> } | null,
): ImageBackdropValue {
  const uri = source?.uri ?? null;
  const headers = source?.headers;
  const [value, setValue] = useState<ImageBackdropValue>(() =>
    uri ? (backdropCache.get(uri) ?? null) : null,
  );

  useEffect(() => {
    if (!uri) {
      setValue(null);
      return;
    }
    const cached = backdropCache.get(uri);
    if (cached !== undefined) {
      setValue(cached);
      return;
    }
    let live = true;
    setValue(null);
    resolveBackdrop(uri, headers)
      .then(resolved => {
        cacheSet(uri, resolved);
        if (live) {
          setValue(resolved);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [uri, headers]);

  return value;
}
