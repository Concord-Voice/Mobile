/**
 * Concord Voice mobile client. Supports all 4 prototype themes
 * (Concord, Leviathan, Fox Den, Hacker) and complete Auth/Onboarding flows.
 */
import { useEffect, useRef } from 'react';
import { AppState, StatusBar, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { setAuthorityCryptoBackend } from './src/authority/backend';
import { nativeAuthorityBackend } from './src/authority/nativeBackend';
import {
  AppLockController,
  registerActiveAppLockController,
} from './src/security/appLockController';
import { useSession } from './src/state/session';
import { useAccountRecoveryStore } from './src/stores/accountRecoveryStore';
import { useSecurityStore } from './src/stores/securityStore';
import { AccountRecoveryModeScreen } from './src/ui/AccountRecoveryModeScreen';
import { AppLockOverlay } from './src/ui/AppLockOverlay';
import {
  RecoveryReset,
  RecoveryVerify,
  RegisterVerify,
} from './src/ui/AuthScreens';
import { Home } from './src/ui/Home';
import { MfaCode, SignIn } from './src/ui/SignIn';
import { useTheme } from './src/ui/theme';

// Register the production native (Swift/Kotlin) Authority v1 crypto backend on startup.
setAuthorityCryptoBackend(nativeAuthorityBackend);

function AppShell() {
  const theme = useTheme();
  const stage = useSession(s => s.stage);
  const restore = useSession(s => s.restore);
  const signOut = useSession(s => s.signOut);
  const canResume = useSession(s => s.canResume);
  const canUnlockWithPassword = useSession(s => s.canUnlockWithPassword);
  const lockSessionKeys = useSession(s => s.lockSessionKeys);
  const reunlockWithBiometrics = useSession(s => s.reunlockWithBiometrics);
  const reunlockWithPassword = useSession(s => s.reunlockWithPassword);
  const locked = useSecurityStore(s => s.locked);
  const unlockError = useSecurityStore(s => s.unlockError);
  const appLockEnabled = useSecurityStore(s => s.appLockEnabled);
  const inactivityTimeoutSec = useSecurityStore(s => s.inactivityTimeoutSec);
  const hydrateSecurity = useSecurityStore(s => s.hydrate);
  const resetLockState = useSecurityStore(s => s.resetLockState);
  const lockControllerRef = useRef<AppLockController | null>(null);

  if (!lockControllerRef.current) {
    lockControllerRef.current = new AppLockController({
      isSignedIn: () => useSession.getState().stage.kind === 'signed_in',
      isAppLockEnabled: () => useSecurityStore.getState().appLockEnabled,
      getInactivityTimeoutSec: () =>
        useSecurityStore.getState().inactivityTimeoutSec,
      isLocked: () => useSecurityStore.getState().locked,
      isExternalPromptActive: () =>
        useSecurityStore.getState().nativePromptDepth > 0,
      onLock: () => {
        useSession
          .getState()
          .lockSessionKeys()
          .catch(() => {});
      },
    });
  }

  useEffect(() => {
    restore();
    hydrateSecurity().catch(() => {});
  }, [restore, hydrateSecurity]);

  useEffect(() => {
    const controller = lockControllerRef.current!;
    registerActiveAppLockController(controller);
    const sub = AppState.addEventListener('change', nextState => {
      controller.handleAppStateChange(nextState);
    });
    return () => {
      sub.remove();
      registerActiveAppLockController(null);
      controller.dispose();
    };
  }, []);

  useEffect(() => {
    const controller = lockControllerRef.current!;
    if (stage.kind !== 'signed_in') {
      resetLockState();
      controller.clearInactivityTimer();
      return;
    }
    if (appLockEnabled && !locked) {
      controller.scheduleInactivityTimer();
    } else {
      controller.clearInactivityTimer();
    }
  }, [stage.kind, appLockEnabled, inactivityTimeoutSec, locked, resetLockState]);

  const showLockOverlay = stage.kind === 'signed_in' && locked;

  return (
    <>
      <StatusBar barStyle="light-content" />
      {stage.kind === 'starting' ? (
        <View style={[styles.starting, { backgroundColor: theme.bgPrimary }]} />
      ) : null}
      {stage.kind === 'signed_in' ? (
        <View style={styles.root}>
          <View
            style={styles.root}
            accessibilityElementsHidden={showLockOverlay}
            importantForAccessibility={
              showLockOverlay ? 'no-hide-descendants' : 'auto'
            }
            onStartShouldSetResponderCapture={() => {
              if (!showLockOverlay) {
                lockControllerRef.current?.recordActivity();
              }
              return false;
            }}
          >
            <Home />
          </View>
          {showLockOverlay ? (
            <AppLockOverlay
              error={unlockError}
              canUseBiometrics={canResume}
              canUsePassword={canUnlockWithPassword}
              onUnlockBiometric={async () => {
                const controller = lockControllerRef.current!;
                useSecurityStore.getState().setUnlockError(null);
                await controller.withNativePrompt(async () => {
                  const ok = await reunlockWithBiometrics();
                  if (!ok) {
                    useSecurityStore
                      .getState()
                      .setUnlockError(
                        'Biometric unlock failed. Try again or enter your password.',
                      );
                  }
                });
              }}
              onUnlockPassword={async password => {
                useSecurityStore.getState().setUnlockError(null);
                try {
                  await reunlockWithPassword(password);
                } catch (err) {
                  useSecurityStore
                    .getState()
                    .setUnlockError(
                      err instanceof Error
                        ? err.message
                        : 'Unable to unlock with password.',
                    );
                }
              }}
              onLogOut={async () => {
                await lockSessionKeys().catch(() => {});
                await signOut();
              }}
            />
          ) : null}
        </View>
      ) : null}
      {stage.kind === 'mfa' ? <MfaCode methods={stage.methods} /> : null}
      {stage.kind === 'recovery_mfa' ? (
        <MfaCode methods={stage.methods} isRecovery />
      ) : null}
      {stage.kind === 'register_verify' ? (
        <RegisterVerify email={stage.email} />
      ) : null}
      {stage.kind === 'recovery_verify' ? (
        <RecoveryVerify email={stage.email} format={stage.format} />
      ) : null}
      {stage.kind === 'recovery_reset' ? (
        <RecoveryReset
          recoveryToken={stage.recoveryToken}
          hasRecoveryKey={stage.hasRecoveryKey}
          hasTrustedDevices={stage.hasTrustedDevices}
        />
      ) : null}
      {stage.kind === 'in_recovery' ? (
        <AccountRecoveryModeScreen
          hasActiveSession={stage.hasActiveSession}
          portalUrl={stage.portalUrl}
          onExit={async () => {
            if (stage.hasActiveSession) {
              await signOut();
            } else {
              useAccountRecoveryStore.getState().reset();
              useSession.setState({ stage: { kind: 'signed_out' } });
            }
          }}
        />
      ) : null}
      {stage.kind === 'signed_out' ? <SignIn /> : null}
    </>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppShell />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  starting: { flex: 1 },
  root: { flex: 1 },
});
