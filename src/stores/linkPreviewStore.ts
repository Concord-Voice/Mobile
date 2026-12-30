/**
 * Client-side link preview policy, LRU cache, and per-message UI state.
 * Mirrors Desktop `desktop/src/renderer/stores/ui/linkPreviewStore.ts`.
 */
import { create } from 'zustand';
import type { MobileLinkPreviewData } from '../services/linkPreviewService';
import {
  DEFAULT_LINK_PREVIEW_POLICY,
  applyTrustDomainToPolicy,
  sanitizeLinkPreviewPolicy,
  type LinkPreviewPolicy,
  type LinkPreviewPolicyMode,
} from '../utils/linkPreview';

const MAX_CACHE_ENTRIES = 64;
/** Thumbnails are base64 text of up to 2.7 million characters each. */
const MAX_CACHE_CHARS = 24_000_000;

export interface LinkPreviewStoreState {
  policy: LinkPreviewPolicy;
  cache: Map<string, MobileLinkPreviewData>;
  onDemandUnlocked: Set<string>;
  dismissed: Set<string>;
  setMode: (mode: LinkPreviewPolicyMode) => void;
  setStripTrackingParams: (enabled: boolean) => void;
  trustDomain: (rawHostname: string) => {
    ok: boolean;
    error?: 'invalid_domain' | 'list_full';
  };
  removeAllowDomain: (domain: string) => void;
  cachePreview: (url: string, preview: MobileLinkPreviewData) => void;
  getCachedPreview: (url: string) => MobileLinkPreviewData | undefined;
  unlockOnDemand: (key: string) => void;
  dismiss: (key: string) => void;
  /** App lock: forgets fetched content and keeps the policy. */
  clearCache: () => void;
  /** Sign-out: forgets the policy too, so the next account starts with the default. */
  reset: () => void;
}

export const useLinkPreviewStore = create<LinkPreviewStoreState>(
  (set, get) => ({
    policy: DEFAULT_LINK_PREVIEW_POLICY,
    cache: new Map(),
    onDemandUnlocked: new Set(),
    dismissed: new Set(),

    setMode: mode =>
      set(state => ({
        policy: sanitizeLinkPreviewPolicy({ ...state.policy, mode }),
      })),

    setStripTrackingParams: enabled =>
      set(state => ({
        policy: { ...state.policy, stripTrackingParams: enabled },
      })),

    trustDomain: rawHostname => {
      const result = applyTrustDomainToPolicy(get().policy, rawHostname);
      if ('error' in result) {
        return { ok: false, error: result.error };
      }
      set({ policy: result.policy });
      return { ok: true };
    },

    removeAllowDomain: domain =>
      set(state => ({
        policy: {
          ...state.policy,
          allowDomains: state.policy.allowDomains.filter(d => d !== domain),
        },
      })),

    cachePreview: (url, preview) =>
      set(state => {
        const next = new Map(state.cache);
        next.delete(url);
        next.set(url, preview);
        let chars = 0;
        for (const p of next.values()) chars += p.thumbnailDataUri?.length ?? 0;
        for (const [key, p] of next) {
          if (next.size <= MAX_CACHE_ENTRIES && chars <= MAX_CACHE_CHARS) break;
          next.delete(key);
          chars -= p.thumbnailDataUri?.length ?? 0;
        }
        return { cache: next };
      }),

    getCachedPreview: url => get().cache.get(url),

    unlockOnDemand: key =>
      set(state => {
        if (state.onDemandUnlocked.has(key)) return state;
        const next = new Set(state.onDemandUnlocked);
        next.add(key);
        return { onDemandUnlocked: next };
      }),

    dismiss: key =>
      set(state => {
        if (state.dismissed.has(key)) return state;
        const next = new Set(state.dismissed);
        next.add(key);
        return { dismissed: next };
      }),

    clearCache: () =>
      set({
        cache: new Map(),
        onDemandUnlocked: new Set(),
        dismissed: new Set(),
      }),

    reset: () => {
      get().clearCache();
      set({ policy: DEFAULT_LINK_PREVIEW_POLICY });
    },
  }),
);
