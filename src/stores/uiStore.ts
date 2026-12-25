/**
 * Non-secret UI preferences and transient shell state store.
 *
 * Uses Zod-validated memory storage (`createValidatedStorage` +
 * `createMemoryStorage`) so theme/density never touch the 5-field
 * Keychain/Keystore session record. Disk persistence for non-secret UI
 * preferences will plug in once a non-secret storage adapter lands.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { z } from '../protocol/initZod';
import type { PresenceStatus } from '../types/auth';
import { createMemoryStorage, createValidatedStorage } from './storage';

export const THEME_NAMES = ['concord', 'leviathan', 'foxden', 'hacker'] as const;
export type ThemeName = (typeof THEME_NAMES)[number];

export const MESSAGE_DENSITIES = ['comfortable', 'compact'] as const;
export type MessageDensity = (typeof MESSAGE_DENSITIES)[number];

export type ShellConnectionState =
  | 'connected'
  | 'reconnecting'
  | 'offline'
  | 'just_connected';

const UIPrefsSchema = z.object({
  theme: z.enum(THEME_NAMES),
  density: z.enum(MESSAGE_DENSITIES),
});

export interface UIState {
  theme: ThemeName;
  density: MessageDensity;
  expandedFolderIds: Record<string, boolean>;
  presenceStatus: PresenceStatus;
  connectionState: ShellConnectionState;
  setTheme(theme: ThemeName): void;
  setDensity(density: MessageDensity): void;
  toggleFolder(folderId: string): void;
  setPresenceStatus(status: PresenceStatus): void;
  setConnectionState(state: ShellConnectionState): void;
  /** Clears session-scoped shell state while preserving chosen theme/density. */
  resetSessionState(): void;
  /** Full reset (for tests). */
  reset(): void;
}

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
      theme: 'concord',
      density: 'comfortable',
      expandedFolderIds: {},
      presenceStatus: 'online',
      connectionState: 'connected',

      setTheme(theme) {
        if (!THEME_NAMES.includes(theme)) return;
        set({ theme });
      },

      setDensity(density) {
        if (!MESSAGE_DENSITIES.includes(density)) return;
        set({ density });
      },

      toggleFolder(folderId) {
        if (
          folderId === '__proto__' ||
          folderId === 'constructor' ||
          folderId === 'prototype'
        ) {
          return;
        }
        const current = get().expandedFolderIds;
        const isOpen = Object.prototype.hasOwnProperty.call(current, folderId)
          ? current[folderId]
          : false;
        set({
          expandedFolderIds: {
            ...current,
            [folderId]: !isOpen,
          },
        });
      },

      setPresenceStatus(presenceStatus) {
        set({ presenceStatus });
      },

      setConnectionState(connectionState) {
        set({ connectionState });
      },

      resetSessionState() {
        set({
          expandedFolderIds: {},
          presenceStatus: 'online',
          connectionState: 'connected',
        });
      },

      reset() {
        set({
          theme: 'concord',
          density: 'comfortable',
          expandedFolderIds: {},
          presenceStatus: 'online',
          connectionState: 'connected',
        });
      },
    }),
    {
      name: 'concord-ui-prefs',
      storage: createValidatedStorage(UIPrefsSchema, createMemoryStorage()),
      partialize: state => ({
        theme: state.theme,
        density: state.density,
      }),
    },
  ),
);
