/**
 * App-lock & inactivity auto-lock controller.
 *
 * Defeats the Android BiometricPrompt / autofill infinite re-lock pitfall by:
 * 1. Ignoring AppState 'inactive' (only tracking transitions into 'background').
 * 2. Tracking active native prompt depth + a 2,000 ms post-prompt cooldown.
 * 3. Enforcing a 1,500 ms transient background grace window for OS autofill popups.
 * 4. Exempting all pre-auth / MFA / recovery stages (locks only when signed_in).
 */
export const POST_PROMPT_COOLDOWN_MS = 2_000;
export const TRANSIENT_BACKGROUND_GRACE_MS = 1_500;
export const ACTIVITY_THROTTLE_MS = 1_000;

export type AppLockCallbacks = {
  isSignedIn(): boolean;
  isAppLockEnabled(): boolean;
  getInactivityTimeoutSec(): number;
  isLocked(): boolean;
  onLock(): void;
  isExternalPromptActive?: () => boolean;
  now?: () => number;
};

export class AppLockController {
  private readonly cb: AppLockCallbacks;
  private readonly now: () => number;
  private lastState = 'active';
  private backgroundedAt: number | null = null;
  private nativePromptDepth = 0;
  private cooldownUntil = 0;
  private lastActivityAt = 0;
  private inactivityTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(callbacks: AppLockCallbacks) {
    this.cb = callbacks;
    this.now = callbacks.now ?? Date.now;
  }

  beginNativePrompt(): void {
    this.nativePromptDepth += 1;
  }

  endNativePrompt(): void {
    if (this.nativePromptDepth > 0) this.nativePromptDepth -= 1;
    if (this.nativePromptDepth === 0) {
      this.cooldownUntil = this.now() + POST_PROMPT_COOLDOWN_MS;
      if (this.inactivityTimer === null && this.backgroundedAt === null) {
        this.scheduleInactivityTimer();
      }
    }
  }

  async withNativePrompt<T>(work: () => Promise<T>): Promise<T> {
    this.beginNativePrompt();
    try {
      return await work();
    } finally {
      this.endNativePrompt();
    }
  }

  isPromptSuppressed(): boolean {
    return (
      this.nativePromptDepth > 0 ||
      Boolean(this.cb.isExternalPromptActive?.()) ||
      this.now() < this.cooldownUntil
    );
  }

  handleAppStateChange(nextState: string): void {
    // Never lock on 'inactive' (Face ID sheets, Control Center, call banners, autofill).
    // Leave lastState & backgroundedAt untouched so iOS background -> inactive -> active
    // still evaluates the elapsed background time when 'active' arrives.
    if (nextState === 'inactive') return;

    this.lastState = nextState;

    if (nextState === 'background') {
      if (
        !this.isPromptSuppressed() &&
        this.cb.isSignedIn() &&
        this.backgroundedAt === null
      ) {
        this.backgroundedAt = this.now();
      }
      this.clearInactivityTimer();
      return;
    }

    if (nextState === 'active') {
      if (this.backgroundedAt === null) {
        this.scheduleInactivityTimer();
        return;
      }
      const bgAt = this.backgroundedAt;
      this.backgroundedAt = null;
      if (
        !this.cb.isSignedIn() ||
        !this.cb.isAppLockEnabled() ||
        this.cb.isLocked() ||
        this.isPromptSuppressed()
      ) {
        this.scheduleInactivityTimer();
        return;
      }
      const elapsed = Math.max(0, this.now() - bgAt);
      const timeoutSec = this.cb.getInactivityTimeoutSec();
      const thresholdMs =
        timeoutSec === 0
          ? TRANSIENT_BACKGROUND_GRACE_MS
          : Math.max(TRANSIENT_BACKGROUND_GRACE_MS, timeoutSec * 1000);
      if (elapsed >= thresholdMs) {
        this.cb.onLock();
        return;
      }
      this.scheduleInactivityTimer();
    }
  }

  recordActivity(): void {
    if (
      !this.cb.isSignedIn() ||
      !this.cb.isAppLockEnabled() ||
      this.cb.isLocked()
    ) {
      return;
    }
    const ts = this.now();
    if (ts - this.lastActivityAt < ACTIVITY_THROTTLE_MS) return;
    this.lastActivityAt = ts;
    this.scheduleInactivityTimer();
  }

  scheduleInactivityTimer(delayMs?: number): void {
    this.clearInactivityTimer();
    if (
      !this.cb.isSignedIn() ||
      !this.cb.isAppLockEnabled() ||
      this.cb.isLocked()
    ) {
      return;
    }
    const timeoutSec = this.cb.getInactivityTimeoutSec();
    if (timeoutSec <= 0) return;
    const waitMs = delayMs ?? timeoutSec * 1000;
    this.inactivityTimer = setTimeout(() => {
      this.inactivityTimer = null;
      if (
        !this.cb.isSignedIn() ||
        !this.cb.isAppLockEnabled() ||
        this.cb.isLocked()
      ) {
        return;
      }
      if (this.isPromptSuppressed()) {
        const retryMs = Math.max(
          POST_PROMPT_COOLDOWN_MS,
          this.cooldownUntil - this.now(),
        );
        this.scheduleInactivityTimer(retryMs);
        return;
      }
      this.cb.onLock();
    }, waitMs);
  }

  clearInactivityTimer(): void {
    if (this.inactivityTimer !== null) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
  }

  dispose(): void {
    this.clearInactivityTimer();
    this.inactivityTimer = null;
    this.backgroundedAt = null;
    this.nativePromptDepth = 0;
    this.cooldownUntil = 0;
  }
}

let activeController: AppLockController | null = null;

export function registerActiveAppLockController(
  ctrl: AppLockController | null,
): void {
  activeController = ctrl;
}

/** Records user interaction (including software-keyboard typing) against the active lock controller. */
export function recordUserActivity(): void {
  activeController?.recordActivity();
}
