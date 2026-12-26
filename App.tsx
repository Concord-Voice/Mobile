/**
 * Concord Voice mobile client. Supports all 4 prototype themes
 * (Concord, Leviathan, Fox Den, Hacker) and complete Auth/Onboarding flows.
 */
import { useEffect } from 'react';
import { StatusBar, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useSession } from './src/state/session';
import {
  RecoveryReset,
  RecoveryVerify,
  RegisterVerify,
} from './src/ui/AuthScreens';
import { Home } from './src/ui/Home';
import { MfaCode, SignIn } from './src/ui/SignIn';
import { useTheme } from './src/ui/theme';

function AppShell() {
  const theme = useTheme();
  const stage = useSession(s => s.stage);
  const restore = useSession(s => s.restore);

  useEffect(() => {
    restore();
  }, [restore]);

  return (
    <>
      <StatusBar barStyle="light-content" />
      {stage.kind === 'starting' ? (
        <View style={[styles.starting, { backgroundColor: theme.bgPrimary }]} />
      ) : null}
      {stage.kind === 'signed_in' ? <Home /> : null}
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
});
