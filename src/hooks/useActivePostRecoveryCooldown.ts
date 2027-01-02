/**
 * Deadline-aware hook tracking whether a post-recovery cooldown is active.
 * Caps `setTimeout` delays to avoid 32-bit signed timer overflow on Hermes.
 */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import {
  formatCooldownRemaining,
  isCooldownActive,
  useAccountRecoveryStore,
} from '../stores/accountRecoveryStore';

const MAX_TIMEOUT_MS = 2_147_483_647;
const MINUTE_MS = 60_000;
const SECOND_MS = 1_000;

export interface ActivePostRecoveryCooldown {
  active: boolean;
  remainingLabel: string | null;
  cooldownUntil: string | null;
}

function nextRefreshDelayMs(remainingMs: number): number {
  if (remainingMs <= 0) return 0;
  if (remainingMs <= MINUTE_MS) {
    const subSecond = remainingMs % SECOND_MS;
    return Math.min(subSecond > 0 ? subSecond : SECOND_MS, MAX_TIMEOUT_MS);
  }
  const subMinute = remainingMs % MINUTE_MS;
  return Math.min(subMinute > 0 ? subMinute : MINUTE_MS, MAX_TIMEOUT_MS);
}

export function useActivePostRecoveryCooldown(): ActivePostRecoveryCooldown {
  const cooldownUntil = useAccountRecoveryStore(s => s.cooldownUntil);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
  }, [cooldownUntil]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        setNowMs(Date.now());
      }
    });
    return () => {
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (!cooldownUntil) return undefined;
    const deadlineMs = Date.parse(cooldownUntil);
    if (!Number.isFinite(deadlineMs)) return undefined;

    const remainingMs = deadlineMs - nowMs;
    if (remainingMs <= 0) return undefined;

    const delayMs = nextRefreshDelayMs(remainingMs);
    const timer = setTimeout(() => {
      setNowMs(Date.now());
    }, delayMs);

    return () => {
      clearTimeout(timer);
    };
  }, [cooldownUntil, nowMs]);

  const active = isCooldownActive(cooldownUntil, nowMs);
  const remainingLabel = active
    ? formatCooldownRemaining(cooldownUntil, nowMs)
    : null;

  return {
    active,
    remainingLabel,
    cooldownUntil: active ? cooldownUntil : null,
  };
}
