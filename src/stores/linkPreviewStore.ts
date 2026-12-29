/**
 * Client-side link preview policy, LRU cache, and per-message UI state.
 * Mirrors Desktop `desktop/src/renderer/stores/ui/linkPreviewStore.ts`.
 */
import { create } from 'zustand';
import type { MobileLinkPreviewData } from '../services/linkPreviewService';
import {
  DEFAULT_LINK_PREVIEW_POLICY,
  applyTrustDomainToPolicy,
  normalizeDomainEntry,
  sanitizeLinkPreviewPolicy,
  type LinkPreviewPolicy,
  type LinkPreviewPolicyMode,
} from '../utils/linkPreview';

const MAX_CACHE_ENTRIES = 64;

export interface LinkPreviewStoreState {
  policy: LinkPreviewPolicy;
  cache: Map<string, MobileLinkPreviewData>;
  onDemandUnlocked: Set<string>;
  dismissed: Set<string>;
  setPolicy: (policy: LinkPreviewPolicy) => void;
  setMode: (mode: LinkPreviewPolicyMode) => void;
  setStripTrackingParams: (enabled: boolean) => void;
  trustDomain: (rawHostname: string) => {
    ok: boolean;
    error?: 'invalid_domain' | 'list_full';
  };
  removeAllowDomain: (domain: string) => void;
  addDenyDomain: (rawHostname: string) => boolean;
  removeDenyDomain: (domain: string) => void;
  cachePreview: (url: string, preview: MobileLinkPreviewData) => void;
  getCachedPreview: (url: string) => MobileLinkPreviewData | undefined;
  unlockOnDemand: (key: string) => void;
  isOnDemandUnlocked: (key: string) => boolean;
  dismiss: (key: string) => void;
  isDismissed: (key: string) => boolean;
  clearCache: () => void;
}

export const useLinkPreviewStore = create<LinkPreviewStoreState>(
  (set, get) => ({
    policy: DEFAULT_LINK_PREVIEW_POLICY,
    cache: new Map(),
    onDemandUnlocked: new Set(),
    dismissed: new Set(),

    setPolicy: policy => set({ policy: sanitizeLinkPreviewPolicy(policy) }),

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

    addDenyDomain: rawHostname => {
      const normalized = normalizeDomainEntry(rawHostname);
      if (!normalized) return false;
      set(state => ({
        policy: sanitizeLinkPreviewPolicy({
          ...state.policy,
          denyDomains: [...state.policy.denyDomains, normalized],
        }),
      }));
      return true;
    },

    removeDenyDomain: domain =>
      set(state => ({
        policy: {
          ...state.policy,
          denyDomains: state.policy.denyDomains.filter(d => d !== domain),
        },
      })),

    cachePreview: (url, preview) =>
      set(state => {
        const next = new Map(state.cache);
        if (next.has(url)) {
          next.delete(url);
        } else if (next.size >= MAX_CACHE_ENTRIES) {
          const oldest = next.keys().next().value;
          if (oldest !== undefined) next.delete(oldest);
        }
        next.set(url, preview);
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

    isOnDemandUnlocked: key => get().onDemandUnlocked.has(key),

    dismiss: key =>
      set(state => {
        if (state.dismissed.has(key)) return state;
        const next = new Set(state.dismissed);
        next.add(key);
        return { dismissed: next };
      }),

    isDismissed: key => get().dismissed.has(key),

    clearCache: () =>
      set({
        cache: new Map(),
        onDemandUnlocked: new Set(),
        dismissed: new Set(),
      }),
  }),
);
