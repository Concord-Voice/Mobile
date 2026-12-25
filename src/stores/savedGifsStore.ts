/**
 * Saved KLIPY GIF slugs store (capped and deduplicated).
 * Mobile-portable Zustand store aligned with Desktop savedGifsStore.ts.
 */
import { create } from 'zustand';

const MAX_SAVED_GIFS = 200;
const GIF_SLUG_RE = /^[A-Za-z0-9-]{1,100}$/;

export interface SavedGifsState {
  slugs: string[];
  setSlugs(slugs: string[]): void;
  addSlug(slug: string): void;
  removeSlug(slug: string): void;
  hasSlug(slug: string): boolean;
  reset(): void;
}

export const useSavedGifsStore = create<SavedGifsState>((set, get) => ({
  slugs: [],

  setSlugs(slugs) {
    const seen = new Set<string>();
    const valid: string[] = [];
    for (const slug of slugs) {
      if (GIF_SLUG_RE.test(slug) && !seen.has(slug)) {
        seen.add(slug);
        valid.push(slug);
        if (valid.length >= MAX_SAVED_GIFS) {
          break;
        }
      }
    }
    set({ slugs: valid });
  },

  addSlug(slug) {
    if (!GIF_SLUG_RE.test(slug)) {
      return;
    }
    const rest = get().slugs.filter(s => s !== slug);
    set({ slugs: [slug, ...rest].slice(0, MAX_SAVED_GIFS) });
  },

  removeSlug(slug) {
    set({ slugs: get().slugs.filter(s => s !== slug) });
  },

  hasSlug(slug) {
    return get().slugs.includes(slug);
  },

  reset() {
    set({ slugs: [] });
  },
}));
