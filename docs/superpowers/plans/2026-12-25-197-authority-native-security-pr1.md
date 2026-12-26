# Implementation Plan — Issue #197 PR 1 of 2 (Native Authority Crypto, Head Store, Android Attestation & App-Lock Hooks)

**Branch:** `feature/197-authority-native-security` (from `origin/main` `000d0a5`)  
**Links:** `Refs #197`, `Part of #193`

## Steps
1. **Error enum & handle kinds (Swift + Kotlin lockstep):** add `rollbackRefused` / `headTampered` (23 cases) and `authorityDkx` / `authorityRoot` handles.
2. **Native Authority crypto primitives:** `ConcordAuthorityCrypto` in `ConcordCrypto.swift` (iOS) and `ConcordAuthorityCrypto.kt` (Android) covering `sha384`, `sha512`, `validateRsa4096EkSpki`, `p384TlsPin`, `verifyP384Signature` (P1363), `verifyRsaPssSha256` (`saltLen = 32`), canonical 185B P-384 PKCS#8 parser/encoder, `generateAuthorityDkxKeyPair`, `openDeviceWrap`, and `sealDeviceWrap`.
3. **Monotonic integrity-protected head storage:** `ConcordAuthorityStore` in `ConcordKeychain.swift` (iOS hybrid Keychain + encrypted `Application Support`) and `ConcordAuthorityStore.kt` (Android Keystore AES-256-GCM + `AtomicFile` in `noBackupFilesDir`) on dedicated serial queues/executors.
4. **Android attestation reflection bridge:** `ConcordAttestModule.kt` registered in `ConcordCryptoPackage.kt`, additive `platform`/`reason` in `ConcordAttestModule.swift`, multi-platform `src/ConcordAttest.ts`.
5. **Native app-lock & privacy shield:** `getSecurityPrefs`, `setSecurityPrefs`, `authenticateAppLock` on `ConcordCryptoModule`, `src/ConcordSecurity.ts`, `MainActivity.kt` (`FLAG_SECURE` + API 33 `setRecentsScreenshotEnabled`), `AppDelegate.swift` (`SceneDelegate` non-key `privacyWindow`).
6. **JS bridge wrappers & tests:** `src/ConcordCrypto.ts` typed wrappers, `native/ConcordCrypto/Tests/ConcordAuthorityTests.swift`, `native/ConcordCrypto/android/src/test/java/com/concordvoice/crypto/ConcordAuthorityTest.kt` & `ConcordAttestTest.kt`, `src/__tests__/authorityNativeBridge.test.ts`.
7. **Verification:** `npm run lint`, `npm run typecheck`, `npx jest`, `node --test scripts/native-runtime-probe/*.test.mjs`, local Gradle unit tests if available, zero dependency/lockfile diffs.
8. **Phase 4 reviews, Draft PR, CI watch, ready flip & Phase 8 final review stop.**
