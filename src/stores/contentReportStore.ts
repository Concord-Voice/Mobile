/**
 * Non-persisted Zustand store hosting the Mobile Content Report modal and its
 * initiation-time decrypted message snapshot (#243).
 *
 * Cleared immediately on close, submit, App Lock, and sign-out (`resetAllStores`)
 * so decrypted plaintext evidence never lingers in memory or touches disk.
 */
import { create } from 'zustand';
import type { ConcordApi } from '../core/ConcordApi';
import type { ReportContextType } from '../services/reporting/canonicalReport';
import {
  captureInitiationSnapshot,
  type SnapshottedMessage,
} from '../services/reporting/reportSnapshot';

export interface ReportTarget {
  contextType: ReportContextType;
  contextId: string;
  targetUserId?: string;
  initialMessageId?: string;
  label?: string;
}

export type SnapshotStatus = 'idle' | 'loading' | 'ready' | 'error';

interface ContentReportState {
  contentReportingSupported: boolean;
  isOpen: boolean;
  target: ReportTarget | null;
  snapshotStatus: SnapshotStatus;
  snapshots: ReadonlyArray<SnapshottedMessage>;
  skippedCount: number;
  preselectedIds: ReadonlyArray<string>;
  initialMessageMissing: boolean;
  snapshotError: string | null;
  generation: number;
  setReportingSupported: (supported: boolean) => void;
  openReport: (api: ConcordApi | null, target: ReportTarget) => void;
  clearSnapshot: () => void;
  closeReport: () => void;
  reset: () => void;
}

let activeAbortController: AbortController | null = null;

function cancelActiveSnapshot(): void {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
}

export const useContentReportStore = create<ContentReportState>()((set, get) => ({
  contentReportingSupported: false,
  isOpen: false,
  target: null,
  snapshotStatus: 'idle',
  snapshots: [],
  skippedCount: 0,
  preselectedIds: [],
  initialMessageMissing: false,
  snapshotError: null,
  generation: 0,

  setReportingSupported: supported => {
    set({ contentReportingSupported: supported === true });
    if (supported !== true && get().isOpen) {
      get().closeReport();
    }
  },

  openReport: (api, target) => {
    if (!api || !get().contentReportingSupported || !api.isContentReportingSupported()) {
      return;
    }

    cancelActiveSnapshot();
    const nextGeneration = get().generation + 1;
    const messageContextType =
      target.contextType === 'channel' || target.contextType === 'dm'
        ? target.contextType
        : null;

    set({
      isOpen: true,
      target,
      snapshotStatus: messageContextType ? 'loading' : 'ready',
      snapshots: [],
      skippedCount: 0,
      preselectedIds: [],
      initialMessageMissing: false,
      snapshotError: null,
      generation: nextGeneration,
    });

    if (!messageContextType) {
      return;
    }

    const controller = new AbortController();
    activeAbortController = controller;

    captureInitiationSnapshot({
      api,
      contextType: messageContextType,
      contextId: target.contextId,
      initialMessageId: target.initialMessageId,
      signal: controller.signal,
    }).then(result => {
      if (controller.signal.aborted || get().generation !== nextGeneration) {
        return;
      }
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      if (!result.ok) {
        set({
          snapshotStatus: 'error',
          snapshots: [],
          skippedCount: 0,
          preselectedIds: [],
          initialMessageMissing: false,
          snapshotError: result.message,
        });
        return;
      }
      set({
        snapshotStatus: 'ready',
        snapshots: result.items,
        skippedCount: result.skippedCount,
        preselectedIds: result.preselectedIds,
        initialMessageMissing: result.initialMessageMissing,
        snapshotError: null,
      });
    }).catch(() => {
      if (controller.signal.aborted || get().generation !== nextGeneration) {
        return;
      }
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      set({
        snapshotStatus: 'error',
        snapshots: [],
        skippedCount: 0,
        preselectedIds: [],
        initialMessageMissing: false,
        snapshotError: 'Could not load messages for this report.',
      });
    });
  },

  clearSnapshot: () => {
    cancelActiveSnapshot();
    set(state => ({
      snapshotStatus: 'idle',
      snapshots: [],
      skippedCount: 0,
      preselectedIds: [],
      initialMessageMissing: false,
      snapshotError: null,
      generation: state.generation + 1,
    }));
  },

  closeReport: () => {
    cancelActiveSnapshot();
    set(state => ({
      isOpen: false,
      target: null,
      snapshotStatus: 'idle',
      snapshots: [],
      skippedCount: 0,
      preselectedIds: [],
      initialMessageMissing: false,
      snapshotError: null,
      generation: state.generation + 1,
    }));
  },

  reset: () => {
    cancelActiveSnapshot();
    set(state => ({
      contentReportingSupported: false,
      isOpen: false,
      target: null,
      snapshotStatus: 'idle',
      snapshots: [],
      skippedCount: 0,
      preselectedIds: [],
      initialMessageMissing: false,
      snapshotError: null,
      generation: state.generation + 1,
    }));
  },
}));
