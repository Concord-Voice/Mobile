# Prototype Design System, Navigation Shell & Auth/Onboarding Flows — Design Spec (Issue #195)

**Issue:** https://github.com/Concord-Voice/Mobile/issues/195 (Part of Epic #193)
**Date:** 2026-12-25
**Status:** Approved (`Dynamic` / `On-the-Loop`, Option B+)

## Problem

Mobile currently renders 3 bare dark-only screens (`SignIn.tsx`, `Home.tsx`, `Chat.tsx`) with 11 color tokens, placeholder `Servers`/`Alerts` tabs, and no registration, email verification, password reset / account recovery, SSO interface, or Passkey MFA interface. This diverges from the approved mobile prototype (`Hosted` `b54509398:prototypes/mobile-client/`).

## Design Decision — Option B+ (Zero New Native Dependencies)

- Keep `package.json`, `package-lock.json`, `ios/Podfile`, `ios/Podfile.lock`, `android/app/build.gradle`, `android/app/gradle.lockfile`, `android/app/src/main/AndroidManifest.xml`, `ios/ConcordVoice/ConcordVoice.entitlements`, `native/ConcordCrypto/**`, `src/ConcordCrypto.ts`, and `src/ConcordAttest.ts` completely untouched.
- Bundle `Droidiga.otf` and `SourceSans.otf` directly into `android/app/src/main/assets/fonts/` and `ios/ConcordVoice/Fonts/` (registered via `UIAppFonts` in `ios/ConcordVoice/Info.plist` — approved protected-path edit — and `project.pbxproj`).
- Copy `logo-symbol.svg` and `logo-full.svg` into `assets/brand/` and render crisp pure-RN brand emblem/icons without adding `react-native-svg`.
- Build the navigation shell (bottom tabs, server folder browser, hamburger + 24px left-edge swipe partial server drawer on the Home shell) with React Native primitives (`Animated`, `PanResponder`, `useSafeAreaInsets`).
- Implement capability-gated SSO (`src/core/sso.ts`) and Passkey MFA (`src/core/passkey.ts`) interfaces alongside a strict pure-TS PKCE/state/origin callback validator (`src/core/ssoCallback.ts`), keeping `Info.plist` and `AndroidManifest.xml` free of unverified custom URL schemes or intent filters until server-side mobile redirect URI and AASA/assetlinks land.

## Architecture & Security Invariants

1. **4-Theme Token System (`src/ui/theme.ts`):** `concord`, `leviathan`, `foxden`, `hacker` with WCAG-audited contrast tokens (`foxden` link color `#80d8ff`, `hacker` `onAccent: '#000000'`), platform-mapped OTF names (`FONT_DISPLAY = 'Droidiga'`, `FONT_BODY = Platform.select({ ios: 'SourceSansPro-Regular', android: 'SourceSans' })`), no bold weight applied to single-weight OTFs on Android, no `textTransform: 'uppercase'` on `Droidiga`, and backward-compatible `colors` export.
2. **Stores (`src/stores/uiStore.ts`, `src/stores/profileStore.ts`):**
   - `uiStore` imports `z` from `src/protocol/initZod.ts` (Hermes jitless), uses `createValidatedStorage` with `createMemoryStorage()` (non-secret preferences only; never touches the 5-field Keychain/Keystore session record).
   - `profileStore` holds authenticated `GET /users/me` profile in memory (mapping wire field `header_image_url`, validating `https://`/server-origin image URLs) and clears on `resetAllStores()`.
3. **Auth & Recovery Flows (`src/core/ConcordApi.ts`, `src/state/session.ts`):**
   - `CREDENTIAL_ROUTE` includes `recovery/` so recovery 401s never trigger token refresh.
   - Registration calls native `ConcordCrypto.createIdentity(password)` + `POST /auth/register`, holds `pendingRegistrationHandle` strictly in closure scope (never in Zustand state), adopts it on `POST /auth/register/confirm`, and unconditionally releases it via `releaseKey()` on cancel/abort/expiry/sign-out.
   - Recovery supports both server `token` (43-char recovery key) and `code` (6-digit) formats, models the `mfa_required` discriminated union, calls `POST /auth/recovery/reset-account` with `acknowledge_data_loss: true`, and unconditionally calls `releaseKey(created.privateKeyHandle)` in `finally`.
   - `pendingPassword` stays strictly in closure scope with a 15-minute monotonic TTL and is **not** cleared on `AppState` `'inactive'` or transient `'background'` (preserving OS autofill and mail/authenticator switching).
   - Raw server error bodies are never surfaced; new error codes map to fixed static copy.
4. **SSO Callback Validator (`src/core/ssoCallback.ts`):** Validates PKCE verifier format (43–128 base64url chars), exact scheme/host/path, absence of embedded credentials, constant-time single-use TTL-bounded `state` match, and rejects unsolicited intents.
5. **Licensing:** `assets/fonts/LICENSES.md` preserves Droidiga commercial freeware terms and full SIL OFL 1.1 text for Source Sans Pro; `NOTICE.md` adds `## Bundled fonts` outside `<!-- mobile-npm:start/end -->`.

## Verification

- Jest suites: `themeAndUiStores.test.tsx`, `ssoCallback.test.ts`, `authFlows.test.ts`, `navigationShell.test.tsx`, plus all existing tests.
- Gates: `npm run lint` (0 errors, 0 warnings), `npm run typecheck`, `npm test`, coverage ≥ 85% on new code, Android & iOS Metro release bundles, `plutil -lint ios/ConcordVoice/Info.plist`, `check-pin-exceptions.mjs`, `reject-package-manager-config.sh`, `update-mobile-notice.py --check`, `test_mobile_notice.py`, `sync-native-version.mjs --check`, `verify-changelog.sh`.
