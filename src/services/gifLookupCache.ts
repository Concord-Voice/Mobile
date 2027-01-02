/**
 * Process-scoped KLIPY GIF slug -> proxied URI lookup cache.
 * Extracted so GifPickerSheet can seed the chosen GIF immediately on send,
 * letting inline GifView render on the very first frame without waiting for
 * an extra `/klipy/gifs/items` round-trip.
 */
import type { ConcordApi, Gif } from '../core/ConcordApi';

export type GifLookupEntry = {
  promise: Promise<Gif | null>;
  gif?: Gif | null;
  failedAt?: number;
};

const gifLookups = new WeakMap<ConcordApi, Map<string, GifLookupEntry>>();
const GIF_RETRY_MS = 60_000;

function ensureMap(api: ConcordApi): Map<string, GifLookupEntry> {
  let lookups = gifLookups.get(api);
  if (!lookups) {
    lookups = new Map();
    gifLookups.set(api, lookups);
  }
  return lookups;
}

export function seedGifLookup(api: ConcordApi, slug: string, gif: Gif): void {
  const lookups = ensureMap(api);
  lookups.set(slug, {
    promise: Promise.resolve(gif),
    gif,
  });
}

export function getCachedGif(api: ConcordApi, slug: string): Gif | undefined {
  return gifLookups.get(api)?.get(slug)?.gif ?? undefined;
}

export function lookupGif(api: ConcordApi, slug: string): GifLookupEntry {
  const lookups = ensureMap(api);
  const known = lookups.get(slug);
  if (
    known &&
    (known.failedAt === undefined || Date.now() - known.failedAt < GIF_RETRY_MS)
  ) {
    return known;
  }
  const entry: GifLookupEntry = { promise: api.gif(slug) };
  entry.promise.then(
    gif => {
      entry.gif = gif;
    },
    () => {
      entry.failedAt = Date.now();
    },
  );
  lookups.set(slug, entry);
  return entry;
}
