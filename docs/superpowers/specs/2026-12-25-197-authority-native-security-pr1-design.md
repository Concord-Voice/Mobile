# Native Account-Key Authority Crypto, Monotonic Head Storage, Android Attestation & App-Lock Hooks — Design Spec (Issue #197, PR 1 of 2)

**Issue:** `Concord-Voice/Mobile#197` (`Part of #193`)  
**Scope:** PR 1 of 2 — native & protected surfaces only (`native/ConcordCrypto/**`, `src/ConcordCrypto.ts`, `src/ConcordAttest.ts`, `src/ConcordSecurity.ts`, `ios/ConcordVoice/AppDelegate.swift`, `android/app/src/main/java/com/concordvoice/MainActivity.kt`).  
**Dependency constraint:** Zero changes to `package.json`, `package-lock.json`, `ios/Podfile*`, `ConcordCrypto.podspec`, `android/**/build.gradle`, or `android/app/gradle.lockfile`.

## 1. Error Enum & Purpose-Separated Handle Kinds
- Add `rollbackRefused` / `ROLLBACKREFUSED` (`E_CONCORD_CRYPTO_ROLLBACKREFUSED`) and `headTampered` / `HEADTAMPERED` (`E_CONCORD_CRYPTO_HEADTAMPERED`) to both Swift `ConcordCryptoError` and Kotlin `Failure` (23 cases total in lockstep).
- Add two purpose-separated handle kinds to `ConcordKeyStore` on both platforms:
  - `authorityDkx`: P-384 ECDH-only private key (strictly separate from TDR v2 `p384Private`).
  - `authorityRoot`: P-384 signing-only private key.
  - Reuse `rsaPrivate` for account EK so opened wraps integrate directly with channel key unwrap and biometric persistence.

## 2. Native Account-Key Authority Crypto Primitives
Stateless & handle-based operations exported via `ConcordCryptoModule` (Swift & Kotlin):
- `sha384Base64(dataBase64)` / `sha512Base64(dataBase64)` (empty `""` allowed, canonical base64 enforced).
- `validateRsa4096EkSpki(spkiBase64)`: exact 550B template (`EK_HDR` 33B + 512B modulus with MSB set + `EK_TRL` 5B `0203010001`), RSA-4096 `e=65537`, canonical re-export equality.
- `p384TlsPin(pointBase64)`: validates 97B uncompressed on-curve P-384 (`0x04 || x || y`), encodes canonical 120B SPKI DER, returns `SHA-384(spkiDer)`.
- `verifyP384Signature(pointBase64, messageBase64, signatureBase64)`: 97B uncompressed point + 96B IEEE P1363 `r || s` (never ASN.1 DER). iOS uses CryptoKit `rawRepresentation`; Android uses universal `SHA384withECDSA` with strict `p1363ToDer48` and `1 <= r, s < P384_N` (API 26+ compatible).
- `verifyRsaPssSha256(spkiBase64, messageBase64, signatureBase64)`: validates 550B EK SPKI + 512B sig, SHA-256 / MGF1-SHA-256 / `saltLen = 32`. Android falls back from `"RSASSA-PSS"` to `"SHA256withRSA/PSS"` with explicit `PSSParameterSpec`.
- Canonical 185-byte P-384 PKCS#8 internal helper (`parseCanonicalP384Pkcs8` / `encodeCanonicalP384Pkcs8`, not exported over the RN bridge) enforcing fixed prefix/tag, rejecting inner `[0] parameters`, trailing bytes, 83B encodings omitting `[1] publicKey`, and lying embedded public keys.
- Handle-based `generateAuthorityDkxKeyPair`, `openDeviceWrap`, and `sealDeviceWrap` — zero raw private keys, ECDH `Z`, or HKDF `K` ever cross into JS. All sensitive intermediates zeroed on every exit path.

## 3. Monotonic Integrity-Protected Head Persistence
Executed serially on dedicated `authorityQueue` (Swift) / `authorityExecutor` (Kotlin):
- **iOS hybrid store (`ConcordAuthorityStore` in `ConcordKeychain.swift`):** Keychain (`AfterFirstUnlockThisDeviceOnly`) holds the 32B AES-256-GCM master key and compact monotonic commit header; encrypted blobs live in `Application Support/concord-authority/` (`isExcludedFromBackup`, `completeFileProtectionUntilFirstUserAuthentication`). Handles `HEAD_BLOB_MAX` without hitting Keychain XPC size limits.
- **Android Keystore vault (`ConcordAuthorityStore.kt`):** `noBackupFilesDir/concord-authority/` via `AtomicFile`, encrypted with device-only Keystore AES-256-GCM key (`StrongBox` preferred, TEE fallback, no user-auth requirement) and mandatory per-record AAD.
- **Native monotonicity:** Derives `chain_seq`, `chain_head_entry`, `device_seq`, `device_head_entry`, and pair `chain_head_digest` directly from canonical wire blobs (never trusts JS counters). Enforces non-decreasing `seq`/`dseq`, same-seq entry equality, no dropping `device_head`, irreversible `ever_enrolled`, immutable first-sight `pin`, and lexicographically non-decreasing realm `HighWater`.
- **Fail-closed tamper handling:** Corrupted, swapped, or missing paired blobs throw `E_CONCORD_CRYPTO_HEADTAMPERED` and are **never** deleted or reset to genesis.

## 4. Android Play Integrity Reflection Bridge (`ConcordAttestModule.kt` & `src/ConcordAttest.ts`)
- Zero Gradle/lockfile/license churn: no hard dependency on proprietary `com.google.android.play:integrity`.
- Reports real native Android `versionName(longVersionCode)` and `platform: 'android'`, `reason` (`supported` | `play_services_unavailable` | `unconfigured` | `sdk_not_linked`).
- Computes version-bound `requestHash = base64UrlNoPad(SHA-256("concord-playintegrity-v1" || 0x00 || challenge || 0x00 || version))`.
- Invokes `IntegrityManagerFactory` via reflection when Play Store + manifest `com.concordvoice.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER` (or optional JS-supplied `cloudProjectNumber`) + SDK are present; degrades gracefully otherwise.
- iOS `ConcordAttestModule.swift` adds `platform: 'ios'` and `reason` additively.

## 5. Native App-Lock Auth & Privacy Shield
- Non-secret persisted prefs (`appLockEnabled: false`, `inactivityTimeoutSec: 300`, `privacyScreenEnabled: true`) in `UserDefaults` (iOS) / `SharedPreferences` (Android), exposed via `getSecurityPrefs` / `setSecurityPrefs` + `src/ConcordSecurity.ts`.
- `authenticateAppLock(reason)`: `LAContext` `.deviceOwnerAuthentication` on iOS; `BiometricPrompt` (`BIOMETRIC_STRONG | DEVICE_CREDENTIAL` on API 30+, `setDeviceCredentialAllowed(true)` on API 26–29) on Android.
- **Android:** `MainActivity.onCreate` applies `FLAG_SECURE` (+ `setRecentsScreenshotEnabled(false)` on API 33+) synchronously from persisted prefs and updates dynamically on UI thread.
- **iOS:** `SceneDelegate` maintains a dedicated non-key, non-interactive `privacyWindow: UIWindow` at `.alert` level (never `makeKeyAndVisible()`) covering all in-app windows including `QLPreviewController` and RN `<Modal>` without blocking Face ID.
