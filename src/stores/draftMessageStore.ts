/**
 * Per-channel/DM draft message store with Zod-validated persistence.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { z } from '../protocol/initZod';
import { DOS_PROTECTION_LIMIT } from '../utils/messageCharLimit';
import { createValidatedStorage } from './storage';

const DraftStateSchema = z.object({
  drafts: z
    .record(z.string(), z.string().max(DOS_PROTECTION_LIMIT))
    .refine(r => Object.keys(r).length <= 500, {
      message: 'too many draft entries',
    }),
});

export interface DraftMessageState {
  drafts: Record<string, string>;
  setDraft(scopeId: string, text: string): void;
  getDraft(scopeId: string): string;
  clearDraft(scopeId: string): void;
  reset(): void;
}

export const useDraftMessageStore = create<DraftMessageState>()(
  persist(
    (set, get) => ({
      drafts: {},

      setDraft(scopeId, text) {
        if (
          text.length > DOS_PROTECTION_LIMIT ||
          scopeId === '__proto__' ||
          scopeId === 'constructor' ||
          scopeId === 'prototype'
        ) {
          return;
        }
        const next = { ...get().drafts };
        if (text.length === 0) {
          delete next[scopeId];
        } else {
          next[scopeId] = text;
        }
        set({ drafts: next });
      },

      getDraft(scopeId) {
        const drafts = get().drafts;
        return Object.prototype.hasOwnProperty.call(drafts, scopeId)
          ? drafts[scopeId]
          : '';
      },

      clearDraft(scopeId) {
        if (!Object.prototype.hasOwnProperty.call(get().drafts, scopeId)) {
          return;
        }
        const next = { ...get().drafts };
        delete next[scopeId];
        set({ drafts: next });
      },

      reset() {
        set({ drafts: {} });
      },
    }),
    {
      name: 'concord-drafts',
      storage: createValidatedStorage(DraftStateSchema),
      partialize: state => ({ drafts: state.drafts }),
    },
  ),
);
