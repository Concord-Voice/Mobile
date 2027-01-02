import React from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import {
  type ActivePostRecoveryCooldown,
  useActivePostRecoveryCooldown,
} from '../hooks/useActivePostRecoveryCooldown';
import { useAccountRecoveryStore } from '../stores/accountRecoveryStore';

function Harness({
  onValue,
}: {
  onValue: (value: ActivePostRecoveryCooldown) => void;
}) {
  const value = useActivePostRecoveryCooldown();
  onValue(value);
  return null;
}

describe('useActivePostRecoveryCooldown', () => {
  const BASE_MS = Date.UTC(2027, 0, 2, 12, 0, 0);
  let appStateListener: ((state: AppStateStatus) => void) | null = null;
  let removeMock: jest.Mock;
  let addEventListenerSpy: jest.SpyInstance;
  let activeRenderer: ReactTestRenderer | null = null;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(BASE_MS);
    useAccountRecoveryStore.getState().reset();
    appStateListener = null;
    removeMock = jest.fn();
    addEventListenerSpy = jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_event, listener) => {
        appStateListener = listener as (state: AppStateStatus) => void;
        return { remove: removeMock };
      });
  });

  afterEach(() => {
    if (activeRenderer) {
      act(() => {
        activeRenderer?.unmount();
      });
      activeRenderer = null;
    }
    addEventListenerSpy.mockRestore();
    jest.useRealTimers();
  });

  it('returns inactive when cooldownUntil is null, invalid, or expired', () => {
    let latest: ActivePostRecoveryCooldown | null = null;
    act(() => {
      activeRenderer = create(<Harness onValue={v => (latest = v)} />);
    });
    expect(latest).toEqual({
      active: false,
      remainingLabel: null,
      cooldownUntil: null,
    });

    act(() => {
      useAccountRecoveryStore
        .getState()
        .setCooldown(new Date(BASE_MS - 10_000).toISOString());
    });
    expect(latest).toEqual({
      active: false,
      remainingLabel: null,
      cooldownUntil: null,
    });

    act(() => {
      useAccountRecoveryStore.getState().setCooldown('not-a-date');
    });
    expect(latest).toEqual({
      active: false,
      remainingLabel: null,
      cooldownUntil: null,
    });

    const toUnmount = activeRenderer;
    activeRenderer = null;
    act(() => {
      toUnmount?.unmount();
    });
    expect(removeMock).toHaveBeenCalledTimes(1);
  });

  it('returns active label and refreshes when fake timers advance past sub-minute and minute boundaries', () => {
    const deadline = new Date(BASE_MS + 65_000).toISOString();
    useAccountRecoveryStore.getState().setCooldown(deadline);

    let latest: ActivePostRecoveryCooldown | null = null;
    act(() => {
      activeRenderer = create(<Harness onValue={v => (latest = v)} />);
    });

    expect(latest).toEqual({
      active: true,
      remainingLabel: '2m',
      cooldownUntil: deadline,
    });

    // Advance 5s (sub-minute remainder) -> 60s left, switches to seconds mode.
    act(() => {
      jest.advanceTimersByTime(5_000);
    });
    expect(latest).toEqual({
      active: true,
      remainingLabel: '1m',
      cooldownUntil: deadline,
    });

    // Advance 1s -> 59s left.
    act(() => {
      jest.advanceTimersByTime(1_000);
    });
    expect(latest).toEqual({
      active: true,
      remainingLabel: '59s',
      cooldownUntil: deadline,
    });

    // Jump system time to expiration and fire the next 1s timer tick.
    act(() => {
      jest.setSystemTime(BASE_MS + 65_000);
      jest.advanceTimersByTime(1_000);
    });
    expect(latest).toEqual({
      active: false,
      remainingLabel: null,
      cooldownUntil: null,
    });
  });

  it('caps setTimeout delay for durations longer than 32-bit signed max', () => {
    const farDeadline = new Date(BASE_MS + 3_000_000_000).toISOString();
    const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout');
    useAccountRecoveryStore.getState().setCooldown(farDeadline);

    let latest: ActivePostRecoveryCooldown | null = null;
    act(() => {
      activeRenderer = create(<Harness onValue={v => (latest = v)} />);
    });

    expect(latest!.active).toBe(true);
    for (const [, delay] of setTimeoutSpy.mock.calls) {
      if (typeof delay === 'number') {
        expect(delay).toBeLessThanOrEqual(2_147_483_647);
      }
    }

    setTimeoutSpy.mockRestore();
  });

  it('recomputes when AppState emits active and ignores background', () => {
    const deadline = new Date(BASE_MS + 10_000).toISOString();
    useAccountRecoveryStore.getState().setCooldown(deadline);

    let latest: ActivePostRecoveryCooldown | null = null;
    act(() => {
      activeRenderer = create(<Harness onValue={v => (latest = v)} />);
    });
    expect(latest!.active).toBe(true);

    act(() => {
      jest.setSystemTime(BASE_MS + 15_000);
      appStateListener?.('background');
    });
    expect(latest!.active).toBe(true);

    act(() => {
      appStateListener?.('active');
    });
    expect(latest).toEqual({
      active: false,
      remainingLabel: null,
      cooldownUntil: null,
    });
  });
});
