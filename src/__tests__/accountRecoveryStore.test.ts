import {
  formatCooldownRemaining,
  isCooldownActive,
  useAccountRecoveryStore,
} from '../stores/accountRecoveryStore';
import { resetAllStores } from '../stores/resetAll';

describe('accountRecoveryStore', () => {
  beforeEach(() => {
    useAccountRecoveryStore.getState().reset();
  });

  it('transitions through enterRecovery, setCooldown, clearCooldown, setPostRecoveryReloginNotice, and reset', () => {
    const store = useAccountRecoveryStore.getState();
    store.enterRecovery({
      hasActiveSession: true,
      portalUrl: 'https://api.example.test/recovery/',
    });
    expect(useAccountRecoveryStore.getState()).toMatchObject({
      inRecovery: true,
      hasActiveSession: true,
      recoveryPortalUrl: 'https://api.example.test/recovery/',
    });

    store.setCooldown('2027-01-03T00:00:00Z', 'recent_recovery');
    expect(useAccountRecoveryStore.getState()).toMatchObject({
      cooldownUntil: '2027-01-03T00:00:00Z',
      cooldownReason: 'recent_recovery',
    });

    store.setCooldown('2027-01-04T00:00:00Z');
    expect(useAccountRecoveryStore.getState()).toMatchObject({
      cooldownUntil: '2027-01-04T00:00:00Z',
      cooldownReason: null,
    });

    store.clearCooldown();
    expect(useAccountRecoveryStore.getState()).toMatchObject({
      cooldownUntil: null,
      cooldownReason: null,
    });

    store.setPostRecoveryReloginNotice('Please sign in again.');
    expect(useAccountRecoveryStore.getState().postRecoveryReloginNotice).toBe(
      'Please sign in again.',
    );

    store.reset();
    expect(useAccountRecoveryStore.getState()).toMatchObject({
      inRecovery: false,
      hasActiveSession: false,
      recoveryPortalUrl: null,
      cooldownUntil: null,
      cooldownReason: null,
      postRecoveryReloginNotice: null,
    });
  });

  it('resets useAccountRecoveryStore when resetAllStores() is called', () => {
    useAccountRecoveryStore.getState().enterRecovery({
      hasActiveSession: true,
      portalUrl: 'https://api.example.test/recovery/',
    });
    useAccountRecoveryStore
      .getState()
      .setCooldown('2027-01-03T00:00:00Z', 'cooldown');
    useAccountRecoveryStore
      .getState()
      .setPostRecoveryReloginNotice('Relogin required');

    resetAllStores();

    expect(useAccountRecoveryStore.getState()).toMatchObject({
      inRecovery: false,
      hasActiveSession: false,
      recoveryPortalUrl: null,
      cooldownUntil: null,
      cooldownReason: null,
      postRecoveryReloginNotice: null,
    });
  });

  describe('isCooldownActive', () => {
    const nowMs = Date.UTC(2027, 0, 2, 12, 0, 0);

    it('returns true only for valid future timestamps', () => {
      expect(isCooldownActive(new Date(nowMs + 1000).toISOString(), nowMs)).toBe(
        true,
      );
      expect(isCooldownActive(new Date(nowMs).toISOString(), nowMs)).toBe(false);
      expect(isCooldownActive(new Date(nowMs - 1000).toISOString(), nowMs)).toBe(
        false,
      );
      expect(isCooldownActive(null, nowMs)).toBe(false);
      expect(isCooldownActive('   ', nowMs)).toBe(false);
      expect(isCooldownActive('not-a-timestamp', nowMs)).toBe(false);
    });
  });

  describe('formatCooldownRemaining', () => {
    const nowMs = Date.UTC(2027, 0, 2, 12, 0, 0);
    const isoAtOffset = (ms: number) => new Date(nowMs + ms).toISOString();

    it('formats seconds, minutes, hours, and days', () => {
      expect(formatCooldownRemaining(isoAtOffset(12_300), nowMs)).toBe('13s');
      expect(formatCooldownRemaining(isoAtOffset(10 * 60_000), nowMs)).toBe(
        '10m',
      );
      expect(
        formatCooldownRemaining(isoAtOffset(2 * 3_600_000), nowMs),
      ).toBe('2h');
      expect(
        formatCooldownRemaining(
          isoAtOffset(2 * 3_600_000 + 15 * 60_000),
          nowMs,
        ),
      ).toBe('2h 15m');
      expect(
        formatCooldownRemaining(isoAtOffset(3 * 24 * 3_600_000), nowMs),
      ).toBe('3d');
      expect(
        formatCooldownRemaining(
          isoAtOffset(3 * 24 * 3_600_000 + 5 * 3_600_000),
          nowMs,
        ),
      ).toBe('3d 5h');
    });

    it('returns null for expired, invalid, empty, or null values', () => {
      expect(formatCooldownRemaining(null, nowMs)).toBeNull();
      expect(formatCooldownRemaining('', nowMs)).toBeNull();
      expect(formatCooldownRemaining('invalid', nowMs)).toBeNull();
      expect(formatCooldownRemaining(isoAtOffset(0), nowMs)).toBeNull();
      expect(formatCooldownRemaining(isoAtOffset(-5_000), nowMs)).toBeNull();
    });
  });
});
