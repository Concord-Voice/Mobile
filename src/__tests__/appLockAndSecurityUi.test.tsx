/**
 * Unit & UI tests for:
 * - useSecurityStore (hydrate, updatePrefs, lock/unlock/reset)
 * - AppLockController (inactive ignore, prompt cooldown, transient flicker grace, inactivity timer, auth exemption)
 * - AppLockOverlay (biometric, password fallback, error display, log out escape hatch)
 * - PrivacySafetyScreen (App Lock toggle, auto-lock chips, privacy shield, attestation status, safety number)
 * - YouTab navigation into Privacy & Safety
 */
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('../ConcordSecurity', () => ({
  DEFAULT_SECURITY_PREFS: {
    appLockEnabled: false,
    inactivityTimeoutSec: 300,
    privacyScreenEnabled: true,
  },
  getSecurityPrefs: jest.fn(async () => ({
    appLockEnabled: false,
    inactivityTimeoutSec: 300,
    privacyScreenEnabled: true,
  })),
  setSecurityPrefs: jest.fn(async () => undefined),
  authenticateAppLock: jest.fn(async () => true),
}));

jest.mock('../ConcordAttest', () => ({
  nativeAttester: jest.fn(() => ({
    info: jest.fn(async () => ({
      supported: true,
      platform: 'android',
      hasKey: false,
    })),
  })),
}));

import * as ConcordSecurity from '../ConcordSecurity';
import {
  ACTIVITY_THROTTLE_MS,
  AppLockController,
  POST_PROMPT_COOLDOWN_MS,
  TRANSIENT_BACKGROUND_GRACE_MS,
  recordUserActivity,
  registerActiveAppLockController,
} from '../security/appLockController';
import { useSecurityStore } from '../stores/securityStore';
import { AppLockOverlay } from '../ui/AppLockOverlay';
import { PrivacySafetyScreen } from '../ui/PrivacySafetyScreen';
import { YouTab } from '../ui/YouTab';

const mockedSecurity = jest.mocked(ConcordSecurity);

function textContent(node: ReactTestRenderer.ReactTestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : textContent(child)))
    .join('');
}

function hasText(
  tree: ReactTestRenderer.ReactTestRenderer,
  target: string,
): boolean {
  return textContent(tree.root).includes(target);
}

describe('useSecurityStore', () => {
  beforeEach(() => {
    useSecurityStore.setState({
      appLockEnabled: false,
      inactivityTimeoutSec: 300,
      privacyScreenEnabled: true,
      hydrated: false,
      locked: false,
      unlockError: null,
      ownSafetyNumber: null,
      verifiedDevices: [],
    });
    jest.clearAllMocks();
  });

  it('hydrates and updates security preferences', async () => {
    mockedSecurity.getSecurityPrefs.mockResolvedValue({
      appLockEnabled: true,
      inactivityTimeoutSec: 60,
      privacyScreenEnabled: false,
    });
    await useSecurityStore.getState().hydrate();
    expect(useSecurityStore.getState().hydrated).toBe(true);
    expect(useSecurityStore.getState().appLockEnabled).toBe(true);
    expect(useSecurityStore.getState().inactivityTimeoutSec).toBe(60);

    await useSecurityStore.getState().updatePrefs({ privacyScreenEnabled: true });
    expect(mockedSecurity.setSecurityPrefs).toHaveBeenCalledWith({
      appLockEnabled: true,
      inactivityTimeoutSec: 60,
      privacyScreenEnabled: true,
    });
  });

  it('clears unlock error on lock, increments attachmentCacheGen, and resets lock state cleanly', () => {
    const genBefore = useSecurityStore.getState().attachmentCacheGen;
    useSecurityStore.getState().setUnlockError('bad password');
    useSecurityStore.getState().setLocked(true);
    expect(useSecurityStore.getState().locked).toBe(true);
    expect(useSecurityStore.getState().unlockError).toBeNull();
    expect(useSecurityStore.getState().attachmentCacheGen).toBe(genBefore + 1);

    useSecurityStore.getState().setOwnSafetyNumber('12345 67890');
    useSecurityStore.getState().resetLockState();
    expect(useSecurityStore.getState().locked).toBe(false);
    expect(useSecurityStore.getState().ownSafetyNumber).toBeNull();
    expect(useSecurityStore.getState().attachmentCacheGen).toBe(genBefore + 2);
  });

  it('serializes concurrent updatePrefs calls so later writes see earlier updates', async () => {
    let releaseFirst!: () => void;
    mockedSecurity.setSecurityPrefs
      .mockImplementationOnce(
        () =>
          new Promise<void>(resolve => {
            releaseFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(undefined);

    const p1 = useSecurityStore
      .getState()
      .updatePrefs({ privacyScreenEnabled: false });
    const p2 = useSecurityStore
      .getState()
      .updatePrefs({ inactivityTimeoutSec: 60 });

    await Promise.resolve();
    releaseFirst();
    await Promise.all([p1, p2]);

    expect(mockedSecurity.setSecurityPrefs).toHaveBeenNthCalledWith(1, {
      appLockEnabled: false,
      inactivityTimeoutSec: 300,
      privacyScreenEnabled: false,
    });
    expect(mockedSecurity.setSecurityPrefs).toHaveBeenNthCalledWith(2, {
      appLockEnabled: false,
      inactivityTimeoutSec: 60,
      privacyScreenEnabled: false,
    });
  });
});

describe('AppLockController', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('ignores inactive state and locks after background exceeding grace window', () => {
    let now = 1_000;
    const onLock = jest.fn();
    const ctrl = new AppLockController({
      isSignedIn: () => true,
      isAppLockEnabled: () => true,
      getInactivityTimeoutSec: () => 0,
      isLocked: () => false,
      onLock,
      now: () => now,
    });

    ctrl.handleAppStateChange('inactive');
    ctrl.handleAppStateChange('active');
    expect(onLock).not.toHaveBeenCalled();

    ctrl.handleAppStateChange('background');
    now += TRANSIENT_BACKGROUND_GRACE_MS - 100;
    ctrl.handleAppStateChange('active');
    expect(onLock).not.toHaveBeenCalled();

    ctrl.handleAppStateChange('background');
    now += TRANSIENT_BACKGROUND_GRACE_MS + 100;
    ctrl.handleAppStateChange('active');
    expect(onLock).toHaveBeenCalledTimes(1);

    // iOS resume sequence: background -> inactive -> active MUST still lock.
    ctrl.handleAppStateChange('background');
    now += TRANSIENT_BACKGROUND_GRACE_MS + 500;
    ctrl.handleAppStateChange('inactive');
    ctrl.handleAppStateChange('active');
    expect(onLock).toHaveBeenCalledTimes(2);
    ctrl.dispose();
  });

  it('suppresses locking during native prompt and post-prompt cooldown', async () => {
    let now = 1_000;
    const onLock = jest.fn();
    const ctrl = new AppLockController({
      isSignedIn: () => true,
      isAppLockEnabled: () => true,
      getInactivityTimeoutSec: () => 0,
      isLocked: () => false,
      onLock,
      now: () => now,
    });

    await ctrl.withNativePrompt(async () => {
      ctrl.handleAppStateChange('background');
      now += 10_000;
      ctrl.handleAppStateChange('active');
    });
    expect(onLock).not.toHaveBeenCalled();

    now += POST_PROMPT_COOLDOWN_MS - 100;
    expect(ctrl.isPromptSuppressed()).toBe(true);
    now += 200;
    expect(ctrl.isPromptSuppressed()).toBe(false);
    ctrl.dispose();
  });

  it('re-arms inactivity timer when returning from prompt-suppressed background and retries expiry', () => {
    let now = 1_000;
    const onLock = jest.fn();
    const ctrl = new AppLockController({
      isSignedIn: () => true,
      isAppLockEnabled: () => true,
      getInactivityTimeoutSec: () => 60,
      isLocked: () => false,
      onLock,
      now: () => now,
    });

    ctrl.beginNativePrompt();
    ctrl.handleAppStateChange('background');
    ctrl.handleAppStateChange('active');
    // Timer expires while prompt is still active -> must retry, not drop.
    jest.advanceTimersByTime(60_000);
    expect(onLock).not.toHaveBeenCalled();

    ctrl.endNativePrompt();
    now += POST_PROMPT_COOLDOWN_MS;
    jest.advanceTimersByTime(POST_PROMPT_COOLDOWN_MS);
    expect(onLock).toHaveBeenCalledTimes(1);
    ctrl.dispose();
  });

  it('fires inactivity timer and throttles activity resets', () => {
    let now = 10_000;
    const onLock = jest.fn();
    const ctrl = new AppLockController({
      isSignedIn: () => true,
      isAppLockEnabled: () => true,
      getInactivityTimeoutSec: () => 60,
      isLocked: () => false,
      onLock,
      now: () => now,
    });

    ctrl.scheduleInactivityTimer();
    now += ACTIVITY_THROTTLE_MS + 100;
    ctrl.recordActivity();
    jest.advanceTimersByTime(59_000);
    expect(onLock).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1_000);
    expect(onLock).toHaveBeenCalledTimes(1);
    ctrl.dispose();
  });

  it('never locks during pre-auth / MFA stages', () => {
    let now = 1_000;
    const onLock = jest.fn();
    const ctrl = new AppLockController({
      isSignedIn: () => false,
      isAppLockEnabled: () => true,
      getInactivityTimeoutSec: () => 0,
      isLocked: () => false,
      onLock,
      now: () => now,
    });

    ctrl.handleAppStateChange('background');
    now += 60_000;
    ctrl.handleAppStateChange('active');
    expect(onLock).not.toHaveBeenCalled();
    ctrl.dispose();
  });

  it('recordUserActivity resets the registered controller timer and is safe when cleared', () => {
    let now = 10_000;
    const onLock = jest.fn();
    const ctrl = new AppLockController({
      isSignedIn: () => true,
      isAppLockEnabled: () => true,
      getInactivityTimeoutSec: () => 60,
      isLocked: () => false,
      onLock,
      now: () => now,
    });
    registerActiveAppLockController(ctrl);
    ctrl.scheduleInactivityTimer();
    now += ACTIVITY_THROTTLE_MS + 100;
    jest.advanceTimersByTime(50_000);
    recordUserActivity();
    jest.advanceTimersByTime(59_000);
    expect(onLock).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1_000);
    expect(onLock).toHaveBeenCalledTimes(1);

    registerActiveAppLockController(null);
    expect(() => recordUserActivity()).not.toThrow();
    ctrl.dispose();
  });
});

describe('AppLockOverlay', () => {
  it('supports biometric unlock, password unlock, error display, and logout', async () => {
    const onUnlockBiometric = jest.fn(async () => undefined);
    const onUnlockPassword = jest.fn(async () => undefined);
    const onLogOut = jest.fn(async () => undefined);

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AppLockOverlay
          error="Invalid password"
          canUseBiometrics
          onUnlockBiometric={onUnlockBiometric}
          onUnlockPassword={onUnlockPassword}
          onLogOut={onLogOut}
        />,
      );
    });

    expect(hasText(tree, 'Invalid password')).toBe(true);

    const bioBtn = tree.root.findByProps({
      accessibilityLabel: 'Unlock with biometrics',
    });
    await act(async () => {
      bioBtn.props.onPress();
    });
    expect(onUnlockBiometric).toHaveBeenCalledTimes(1);

    const pwdInput = tree.root.findByProps({
      accessibilityLabel: 'Account password',
    });
    await act(async () => {
      pwdInput.props.onChangeText('correct-horse-battery');
    });
    const pwdBtn = tree.root.findByProps({
      accessibilityLabel: 'Unlock with password',
    });
    await act(async () => {
      pwdBtn.props.onPress();
    });
    expect(onUnlockPassword).toHaveBeenCalledWith('correct-horse-battery');

    const logoutBtn = tree.root.findByProps({
      accessibilityLabel: 'Log out',
    });
    await act(async () => {
      logoutBtn.props.onPress();
    });
    expect(onLogOut).toHaveBeenCalledTimes(1);
    await act(async () => {
      tree.unmount();
    });
  });
});

describe('PrivacySafetyScreen & YouTab navigation', () => {
  beforeEach(() => {
    act(() => {
      useSecurityStore.setState({
        appLockEnabled: false,
        inactivityTimeoutSec: 300,
        privacyScreenEnabled: true,
        hydrated: true,
        locked: false,
        unlockError: null,
        ownSafetyNumber: '11111 22222 33333 44444',
        verifiedDevices: [{ id: 'dev-1', label: 'iPhone', active: true }],
      });
    });
    jest.clearAllMocks();
  });

  it('toggles App Lock after biometric confirmation and renders attestation status', async () => {
    const onBack = jest.fn();
    const onLockNow = jest.fn();
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <PrivacySafetyScreen onBack={onBack} onLockNow={onLockNow} />,
      );
    });

    expect(hasText(tree, 'Google Play Integrity — Active')).toBe(true);
    expect(hasText(tree, '11111 22222 33333 44444')).toBe(true);

    const appLockSwitch = tree.root.findByProps({
      accessibilityLabel: 'App Lock',
    });
    await act(async () => {
      appLockSwitch.props.onPress();
    });
    expect(mockedSecurity.authenticateAppLock).toHaveBeenCalled();
    expect(useSecurityStore.getState().appLockEnabled).toBe(true);

    const lockNowBtn = tree.root.findByProps({
      accessibilityLabel: 'Lock now',
    });
    await act(async () => {
      lockNowBtn.props.onPress();
    });
    expect(onLockNow).toHaveBeenCalledTimes(1);

    const timerChip = tree.root.findByProps({
      accessibilityLabel: 'Auto-lock 1m',
    });
    await act(async () => {
      timerChip.props.onPress();
    });
    expect(useSecurityStore.getState().inactivityTimeoutSec).toBe(60);

    const shieldSwitch = tree.root.findByProps({
      accessibilityLabel: 'Hide app in switcher',
    });
    await act(async () => {
      shieldSwitch.props.onPress();
    });
    expect(useSecurityStore.getState().privacyScreenEnabled).toBe(false);

    const backBtn = tree.root.findByProps({ accessibilityLabel: 'Back' });
    await act(async () => {
      backBtn.props.onPress();
    });
    expect(onBack).toHaveBeenCalledTimes(1);
    await act(async () => {
      tree.unmount();
    });
  });

  it('shows notice when biometric confirmation fails while enabling App Lock', async () => {
    mockedSecurity.authenticateAppLock.mockRejectedValueOnce(
      new Error('cancelled'),
    );
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(<PrivacySafetyScreen onBack={jest.fn()} />);
    });

    const appLockSwitch = tree.root.findByProps({
      accessibilityLabel: 'App Lock',
    });
    await act(async () => {
      appLockSwitch.props.onPress();
    });
    expect(useSecurityStore.getState().appLockEnabled).toBe(false);
    expect(
      hasText(
        tree,
        'Biometrics or device passcode is required to enable App Lock.',
      ),
    ).toBe(true);
    await act(async () => {
      tree.unmount();
    });
  });

  it('navigates from YouTab to Privacy & Safety and back', async () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(<YouTab />);
    });
    const row = tree.root.findByProps({
      accessibilityLabel: 'Privacy & Safety',
    });
    await act(async () => {
      row.props.onPress();
    });
    expect(hasText(tree, 'App Lock')).toBe(true);

    const backBtn = tree.root.findByProps({ accessibilityLabel: 'Back' });
    await act(async () => {
      backBtn.props.onPress();
    });
    expect(hasText(tree, 'Appearance')).toBe(true);
    await act(async () => {
      tree.unmount();
    });
  });
});
