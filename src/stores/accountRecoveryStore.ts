/**
 * In-memory account recovery and post-recovery cooldown state.
 * Never persisted to AsyncStorage or Keychain.
 */
import { create } from 'zustand';

export interface EnterRecoveryInput {
  hasActiveSession: boolean;
  portalUrl: string | null;
}

export interface AccountRecoveryState {
  inRecovery: boolean;
  hasActiveSession: boolean;
  recoveryPortalUrl: string | null;
  cooldownUntil: string | null;
  cooldownReason: string | null;
  postRecoveryReloginNotice: string | null;
  enterRecovery(input: EnterRecoveryInput): void;
  setCooldown(until: string | null, reason?: string | null): void;
  clearCooldown(): void;
  setPostRecoveryReloginNotice(notice: string | null): void;
  reset(): void;
}

function parseDeadlineMs(cooldownUntil: string | null): number | null {
  if (typeof cooldownUntil !== 'string' || !cooldownUntil.trim()) {
    return null;
  }
  const ms = Date.parse(cooldownUntil);
  return Number.isFinite(ms) ? ms : null;
}

export function isCooldownActive(
  cooldownUntil: string | null,
  nowMs: number = Date.now(),
): boolean {
  const deadlineMs = parseDeadlineMs(cooldownUntil);
  return deadlineMs !== null && deadlineMs > nowMs;
}

export function formatCooldownRemaining(
  cooldownUntil: string | null,
  nowMs: number = Date.now(),
): string | null {
  const deadlineMs = parseDeadlineMs(cooldownUntil);
  if (deadlineMs === null || deadlineMs <= nowMs) {
    return null;
  }

  const totalSeconds = Math.ceil((deadlineMs - nowMs) / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }

  const totalMinutes = Math.ceil(totalSeconds / 60);
  if (totalMinutes < 60) {
    return `${totalMinutes}m`;
  }

  const totalHours = Math.floor(totalMinutes / 60);
  const remainingMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remainingMinutes > 0
      ? `${totalHours}h ${remainingMinutes}m`
      : `${totalHours}h`;
  }

  const days = Math.floor(totalHours / 24);
  const remainingHours = totalHours % 24;
  return remainingHours > 0 ? `${days}d ${remainingHours}h` : `${days}d`;
}

export const useAccountRecoveryStore = create<AccountRecoveryState>(set => ({
  inRecovery: false,
  hasActiveSession: false,
  recoveryPortalUrl: null,
  cooldownUntil: null,
  cooldownReason: null,
  postRecoveryReloginNotice: null,

  enterRecovery({ hasActiveSession, portalUrl }) {
    set({
      inRecovery: true,
      hasActiveSession,
      recoveryPortalUrl: portalUrl,
    });
  },

  setCooldown(until, reason = null) {
    set({
      cooldownUntil: until,
      cooldownReason: reason,
    });
  },

  clearCooldown() {
    set({
      cooldownUntil: null,
      cooldownReason: null,
    });
  },

  setPostRecoveryReloginNotice(notice) {
    set({ postRecoveryReloginNotice: notice });
  },

  reset() {
    set({
      inRecovery: false,
      hasActiveSession: false,
      recoveryPortalUrl: null,
      cooldownUntil: null,
      cooldownReason: null,
      postRecoveryReloginNotice: null,
    });
  },
}));
