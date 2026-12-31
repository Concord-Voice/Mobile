import { create } from 'zustand';
import {
  DEFAULT_SECURITY_PREFS,
  getSecurityPrefs,
  setSecurityPrefs,
  type SecurityPrefs,
} from '../ConcordSecurity';
import { useLinkPreviewStore } from './linkPreviewStore';

export const INACTIVITY_TIMEOUT_OPTIONS = [0, 60, 300, 900, 1800] as const;
export type InactivityTimeoutSec = (typeof INACTIVITY_TIMEOUT_OPTIONS)[number];

export type VerifiedDeviceSummary = {
  id: string;
  label: string;
  active: boolean;
};

export type SecurityState = SecurityPrefs & {
  hydrated: boolean;
  locked: boolean;
  unlockError: string | null;
  nativePromptDepth: number;
  attachmentCacheGen: number;
  ownSafetyNumber: string | null;
  verifiedDevices: VerifiedDeviceSummary[];
  hydrate(): Promise<void>;
  updatePrefs(partial: Partial<SecurityPrefs>): Promise<void>;
  setLocked(locked: boolean): void;
  setUnlockError(error: string | null): void;
  beginNativePrompt(): void;
  endNativePrompt(): void;
  setOwnSafetyNumber(safetyNumber: string | null): void;
  setVerifiedDevices(devices: VerifiedDeviceSummary[]): void;
  resetLockState(): void;
};

// Serializes full-snapshot native preference writes so concurrent toggles never clobber each other.
let prefWriteQueue: Promise<void> = Promise.resolve();

export const useSecurityStore = create<SecurityState>((set, get) => ({
  ...DEFAULT_SECURITY_PREFS,
  hydrated: false,
  locked: false,
  unlockError: null,
  nativePromptDepth: 0,
  attachmentCacheGen: 0,
  ownSafetyNumber: null,
  verifiedDevices: [],

  hydrate: async () => {
    const prefs = await getSecurityPrefs();
    set({ ...prefs, hydrated: true });
  },

  updatePrefs: async partial => {
    const run = async () => {
      const current = get();
      const next: SecurityPrefs = {
        appLockEnabled: partial.appLockEnabled ?? current.appLockEnabled,
        inactivityTimeoutSec:
          partial.inactivityTimeoutSec ?? current.inactivityTimeoutSec,
        privacyScreenEnabled:
          partial.privacyScreenEnabled ?? current.privacyScreenEnabled,
      };
      await setSecurityPrefs(next);
      set(next);
    };
    const task = prefWriteQueue.then(run, run);
    prefWriteQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  },

  setLocked: locked => {
    if (locked) {
      useLinkPreviewStore.getState().clearCache();
    }
    set(s => ({
      locked,
      unlockError: locked ? null : s.unlockError,
      attachmentCacheGen: locked
        ? s.attachmentCacheGen + 1
        : s.attachmentCacheGen,
    }));
  },

  setUnlockError: unlockError => set({ unlockError }),

  beginNativePrompt: () =>
    set(s => ({ nativePromptDepth: s.nativePromptDepth + 1 })),

  endNativePrompt: () =>
    set(s => ({ nativePromptDepth: Math.max(0, s.nativePromptDepth - 1) })),

  setOwnSafetyNumber: ownSafetyNumber => set({ ownSafetyNumber }),

  setVerifiedDevices: verifiedDevices => set({ verifiedDevices }),

  resetLockState: () => {
    useLinkPreviewStore.getState().clearCache();
    set(s => ({
      locked: false,
      unlockError: null,
      nativePromptDepth: 0,
      attachmentCacheGen: s.attachmentCacheGen + 1,
      ownSafetyNumber: null,
      verifiedDevices: [],
    }));
  },
}));
