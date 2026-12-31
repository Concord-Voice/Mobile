// Test-only entry selected by ENTRY_FILE. The default app never imports this file.
import { useRef, version as reactVersion } from 'react';
import {
  AppRegistry,
  NativeModules,
  Platform,
  StyleSheet,
  View,
} from 'react-native';
import {
  createIdentity,
  createIdentityKey,
  decryptBlob,
  decryptMessage,
  deriveSplitCredential,
  encryptBlob,
  encryptMessage,
  generateChannelKey,
  loadAccountMemory,
  nativeErrorCode,
  randomBase64,
  reencryptBlob,
  releaseAll,
  releaseKey,
  rewrapIdentityWithSplitWrapKey,
  saveAccountMemory,
  unlockIdentity,
  unwrapChannelKey,
  unwrapIdentityWithSplitWrapKey,
  wrapChannelKey,
} from '../../src/ConcordCrypto';
import manifest from './manifest.generated';

// iOS and Android run the same cases against the same production native module surface.
const cases = [
  'layout',
  'nativeVersion',
  'hermesRuntime',
  'nativeAvailable',
  'identityRoundTrip',
  'channelRoundTrip',
  'tamperRefusal',
  'wrongPasswordRefusal',
  'wrongKindRefusal',
  'releasedHandleRefusal',
  'splitCredential',
  'accountMemory',
  'cleanup',
];
type RuntimeGlobals = {
  HermesInternal?: { getRuntimeProperties?: () => Record<string, unknown> };
  nativeLoggingHook?: (message: string, level: number) => void;
};
const runtime = globalThis as unknown as RuntimeGlobals;
const requireTrue = (value: unknown) => {
  if (!value) throw new Error('probe-check-failed');
};
async function rejects(work: () => Promise<unknown>, code: string) {
  let rejected = false;
  try {
    await work();
  } catch (error) {
    rejected = true;
    requireTrue(nativeErrorCode(error) === code);
  }
  requireTrue(rejected);
}
const tamper = (value: string) =>
  (value[0] === 'A' ? 'B' : 'A') + value.slice(1);

async function exercise() {
  const names = cases;
  const checks: Record<string, boolean> = Object.fromEntries(
    names.map(name => [name, false]),
  );
  let current = 'layout';
  let failureCase: string | null = null;
  let rnVersion = 'unavailable';
  let ossVersion = 'unavailable';
  let build = 'unavailable';
  let nativeAvailable = false;
  const mark = (name: string) => {
    checks[name] = true;
  };
  try {
    requireTrue(/^[0-9a-f]{32}$/.test(manifest.nonce));
    requireTrue(Platform.OS === manifest.platform);
    mark('layout'); // exercise is called only by the real native onLayout callback.
    current = 'nativeVersion';
    const nativeVersion = Platform.constants.reactNativeVersion;
    rnVersion = `${nativeVersion.major}.${nativeVersion.minor}.${nativeVersion.patch}`;
    requireTrue(
      rnVersion === manifest.rnVersion &&
        reactVersion === manifest.reactVersion,
    );
    mark(current);
    current = 'hermesRuntime';
    requireTrue(
      typeof runtime.HermesInternal?.getRuntimeProperties === 'function',
    );
    const properties = runtime.HermesInternal?.getRuntimeProperties?.();
    if (
      typeof properties?.['OSS Release Version'] === 'string' &&
      /^[0-9.]{1,30}$/.test(properties['OSS Release Version'])
    ) {
      ossVersion = properties['OSS Release Version'];
    }
    if (
      typeof properties?.Build === 'string' &&
      /^[A-Za-z0-9 _.-]{1,40}$/.test(properties.Build)
    ) {
      build = properties.Build;
    }
    requireTrue(ossVersion === manifest.ossVersion && build === 'Release');
    mark(current);
    nativeAvailable =
      (NativeModules as { ConcordCryptoModule?: unknown })
        .ConcordCryptoModule != null;
    current = 'nativeAvailable';
    requireTrue(nativeAvailable);
    mark(current);
    current = 'identityRoundTrip';
    // Fresh per-run synthetic input, never a credential and never published.
    const password = manifest.syntheticPassword;
    requireTrue(password.length >= 32);
    const identity = await createIdentity(password);
    requireTrue(identity.keyDerivationAlg === 'argon2id');
    const unlocked = await unlockIdentity(
      password,
      identity.keyDerivationSalt,
      identity.wrappedPrivateKeyBase64,
      identity.keyDerivationAlg,
    );
    mark(current);
    current = 'channelRoundTrip';
    const channel = await generateChannelKey();
    const wrapped = await wrapChannelKey(channel, identity.publicKeySpkiBase64);
    const unwrapped = await unwrapChannelKey(wrapped, unlocked);
    const text = 'Synthetic runtime: Grüße, 漢字, 👋';
    const encrypted = await encryptMessage(text, channel);
    requireTrue((await decryptMessage(encrypted, unwrapped)) === text);
    mark(current);
    current = 'tamperRefusal';
    await rejects(
      () => decryptMessage(tamper(encrypted), unwrapped),
      'E_CONCORD_CRYPTO_AUTHENTICATIONFAILED',
    );
    mark(current);
    current = 'wrongPasswordRefusal';
    await rejects(
      () =>
        unlockIdentity(
          `different-${password}`,
          identity.keyDerivationSalt,
          identity.wrappedPrivateKeyBase64,
          identity.keyDerivationAlg,
        ),
      'E_CONCORD_CRYPTO_AUTHENTICATIONFAILED',
    );
    mark(current);
    current = 'wrongKindRefusal';
    await rejects(
      () => encryptMessage(text, identity.privateKeyHandle),
      'E_CONCORD_CRYPTO_WRONGKEYKIND',
    );
    mark(current);
    current = 'releasedHandleRefusal';
    await releaseKey(channel);
    await rejects(
      () => decryptMessage(encrypted, channel),
      'E_CONCORD_CRYPTO_UNKNOWNHANDLE',
    );
    mark(current);
    current = 'splitCredential';
    const realm = '11111111-1111-4111-8111-111111111111';
    const describe = async (generation: number) =>
      JSON.stringify([
        'split-auth-wrap-v1',
        realm,
        await randomBase64(32),
        generation,
        await randomBase64(16),
        65536,
        3,
        4,
      ]);
    const descriptor = await describe(1);
    const first = await deriveSplitCredential(password, descriptor, realm);
    const again = await deriveSplitCredential(password, descriptor, realm);
    requireTrue(first.authProofBase64Url === again.authProofBase64Url);
    const account = await createIdentityKey();
    const opened = await unwrapIdentityWithSplitWrapKey(
      await rewrapIdentityWithSplitWrapKey(
        account.privateKeyHandle,
        first.wrapKeyHandle,
      ),
      again.wrapKeyHandle,
    );
    requireTrue(opened.publicKeySpkiBase64 === account.publicKeySpkiBase64);
    const next = await deriveSplitCredential(
      password,
      await describe(2),
      realm,
    );
    const moved = await reencryptBlob(
      await encryptBlob('{"probe":true}', first.preferencesKeyHandle),
      first.preferencesKeyHandle,
      next.preferencesKeyHandle,
    );
    requireTrue(
      (await decryptBlob(moved, next.preferencesKeyHandle)) ===
        '{"probe":true}',
    );
    mark(current);
    current = 'accountMemory';
    // A disposable simulator or emulator: nothing else has stored a record.
    requireTrue((await loadAccountMemory()) === null);
    await saveAccountMemory('{"probe":1}');
    await saveAccountMemory('{"probe":2}');
    requireTrue((await loadAccountMemory()) === '{"probe":2}');
    mark(current);
  } catch {
    failureCase = current;
  } finally {
    if (nativeAvailable) {
      try {
        await releaseAll();
        mark('cleanup');
      } catch {
        failureCase ??= 'cleanup';
      }
    }
  }
  const passed =
    failureCase === null && names.every(name => checks[name] === true);
  // Only version/identity metadata and fixed case booleans leave this harness. Never log
  // native return values, handles, plaintext, ciphertext, passwords or raw errors.
  runtime.nativeLoggingHook?.(
    'CONCORD_NATIVE_RUNTIME ' +
      JSON.stringify({
        schema: 1,
        nonce: manifest.nonce,
        sourceHead: manifest.sourceHead,
        platform: manifest.platform,
        rnVersion,
        reactVersion,
        hermes: { ossVersion, build },
        checks,
        passed,
        failureCase,
      }),
    1,
  );
}

function RuntimeProbe() {
  const started = useRef(false);
  return (
    <View
      style={styles.root}
      onLayout={event => {
        const { width, height } = event.nativeEvent.layout;
        if (!started.current && width > 0 && height > 0) {
          started.current = true;
          exercise().catch(() => {}); // No verdict on an unexpected logger failure: the host fails closed.
        }
      }}
    />
  );
}
const styles = StyleSheet.create({ root: { flex: 1 } });
AppRegistry.registerComponent('ConcordVoice', () => RuntimeProbe);
