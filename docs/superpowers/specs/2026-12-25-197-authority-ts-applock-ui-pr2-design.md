# Pure-TS Account-Key Authority Verifier, 573 Parity Vectors, `wrapKey` Gate, App-Lock & Security UI — Design Spec (Issue #197, PR 2 of 2)

**Issue:** `Concord-Voice/Mobile#197` (`Closes #197`, `Part of #193`)  
**Base:** `origin/main` (`8b02b88`, includes PR #208 native foundation).

## 1. Two Codex P2 Native Fixes (from PR #208)
- **Android `AtomicFile` backup recovery (`ConcordAuthorityStore.kt`):** Remove the `if (!f.exists()) return null` pre-check in `AndroidAuthorityVaultBacking.read(key)` so Android 26–29 `AtomicFile.readFully()` recovers `.bak` files after a mid-write crash; return `null` only on `FileNotFoundException`, and fail closed (`HEADTAMPERED`) on any other error.
- **Cross-queue `releaseAll()` serialization (`ConcordCryptoModule.swift` & `ConcordCryptoModule.kt`):** Serialize `releaseAll()` across both crypto and authority queues/executors so an in-flight `openDeviceWrap` or `generateAuthorityDkxKeyPair` cannot re-populate handles after cleanup resolves.

## 2. Pure-TS Account-Key Authority v1 Port (`src/authority/*`)
- Port all 24 files from Desktop `desktop/src/main/authority/` with minimal Hermes-compatibility changes:
  - `backend.ts`: injectable `AuthorityCryptoBackend` (`sha384`, `sha512`, `verifyP384`, `verifyLegacyPSS`, `checkEkSpki`, `p384TlsPin`) selecting `nativeAuthorityBackend` on RN/Hermes and `webCryptoAuthorityBackend` in Node/Jest.
  - `bytes.ts`: pure-JS strict UTF-8 and RFC 4648 Base64 codec (no `Buffer`, `TextEncoder`, `btoa`, `atob`).
  - `trust.ts`: pure-TS `cloneDelegation()` replacing `structuredClone`.
  - `primitives.ts`: delegates crypto ops to `getAuthorityCryptoBackend()`.
  - `wrap.ts`: preserves Desktop's WebCrypto `verifyDeviceWrap` / `sealDeviceWrap` for parity vectors, and exports handle-based `verifyDeviceWrapNative` / `sealDeviceWrapNative` calling `openDeviceWrap` / `sealDeviceWrap` in `src/ConcordCrypto.ts`.
- Vendor `docs/design/account-key-authority-vectors.json` verbatim (`VECTORS_SHA384` pinned in `src/__tests__/authorityVectorsParity.test.ts`).

## 3. `authorityService.ts` & E2EE `wrapKey` Gate
- Persists monotonic `(realm_id, account_id)` heads and realm `HighWater` via native bridge.
- Fails closed with `AuthorityTamperError` on `E_CONCORD_CRYPTO_HEADTAMPERED` or `E_CONCORD_CRYPTO_ROLLBACKREFUSED` before any CSK wrap.
- Optional `RecipientKeyGate` wired into `e2eeService.wrapKeyForMember`, `wrapFreshKeyForMembers`, and `createChannelKeys`.

## 4. Platform-Aware Attestation (`src/core/ConcordApi.ts`)
- Dispatches on `info.platform`: iOS App Attest unchanged; Android requests a Play Integrity token when `supported === true`, otherwise throws non-`ApiError` `AttestationUnavailableError` so `recoverAttestation` surfaces the refusal cleanly without retrying.

## 5. App-Lock, Inactivity Auto-Lock & Privacy UI
- `src/stores/securityStore.ts` + `src/security/appLockController.ts`: ignores `AppState` `'inactive'`, tracks `nativePromptDepth` + 2s post-prompt cooldown + 1.5s transient flicker grace, exempts auth/MFA/recovery screens, releases all native key handles (`e2eeService.clearKeys()` + `releaseAll()`) on lock, and re-unlocks via biometrics or password.
- `src/ui/AppLockOverlay.tsx` (in-window overlay, preserves Android `FLAG_SECURE`), `src/ui/PrivacySafetyScreen.tsx` (wired from `YouTab.tsx`: App Lock toggle, auto-lock timer chips, app-switcher privacy toggle, device attestation status, Safety Numbers & Verified Devices).
