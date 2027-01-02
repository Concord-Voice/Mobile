# Mobile#244 — Implementation Plan

- **Spec:** [`docs/superpowers/specs/2027-01-01-244-mobile-account-recovery-design.md`](../specs/2027-01-01-244-mobile-account-recovery-design.md)
- **Branch:** `feature/244-account-email-password-recovery`
- **Issue:** `Concord-Voice/Mobile#244`
- **Quality gates:** `npm run lint`, `npm run typecheck`, `npm test`, SonarCloud (`Concord-Voice_Mobile`, ≥ 80% new coverage, 0 smells, cognitive complexity `< 15`)

## File Map

### New Files
| File | Purpose |
| --- | --- |
| `src/core/accountAuthContracts.ts` | Single source of truth for Zod v4 (`initZod`) request/response schemas, `ACCOUNT_AUTH_ENDPOINTS`, allowlisted `ApiError.details` parsing, `account_in_recovery` / `post_recovery_cooldown` / `secondary_mfa_*` / `sso_reauth_*` error codes, and RFC3339 `retry_after` parser. |
| `src/utils/recoveryPortalUrl.ts` | Strict `buildRecoveryPortalUrl` reusing `parseStrictUri` from `src/core/ssoCallback.ts` (`https:` required for non-loopback, no userinfo/control chars/backslashes). |
| `src/stores/accountRecoveryStore.ts` | Pure in-memory Zustand store (`inRecovery`, `hasActiveSession`, `recoveryPortalUrl`, `cooldownUntil`, `cooldownReason`) + `isCooldownActive`, `formatCooldownRemaining`. |
| `src/hooks/useActivePostRecoveryCooldown.ts` | Shared deadline-aware cooldown hook (`setTimeout` + `AppState` `'active'` recompute). |
| `src/e2ee/passwordChange.ts` | Atomic split-credential re-wrap orchestration (`wrapUnderNewCredential` → self-check unwrap → `POST /users/me/password` → update local unlock only on HTTP 200; fail-closed on ambiguous transport failure; always release temp `KeyHandle`s in `finally`). |
| `src/ui/components/SecondaryMfaStep.tsx` | Reusable risky-device secondary MFA prompt (`totp`/`email`/`backup_code`, RFC3339 `retry_after` countdown, inline `secondary_mfa_not_ready` / `secondary_mfa_invalid` copy). |
| `src/ui/components/PostRecoveryCooldownBanner.tsx` | Reusable 72h post-recovery cooldown countdown banner. |
| `src/ui/AccountRecoveryModeScreen.tsx` | Root fail-closed recovery screen with validated Recovery Portal handoff (`Linking.openURL` + selectable/copyable URL fallback) and `Log out` / `Back to Sign In`. |
| `src/ui/components/PasswordChangeSection.tsx` | `Settings › Security` password update card (SSO-only detection, password policy validation, `SecondaryMfaStep`, `PostRecoveryCooldownBanner`, `ForgotPasswordInSessionFlow` trigger). |
| `src/ui/components/ForgotPasswordInSessionFlow.tsx` | In-session forgot-password flow (`sendForgotPasswordEmailCode`, supplemental MFA/email code, `recoveryResetPassword` / `recoveryResetAccount` with `acknowledge_data_loss`, forced re-login). |
| `src/ui/AccountSettingsScreen.tsx` | `Settings › Account` screen (current email, pending email badge, `beginPrimaryEmailChange` → code → `confirmPrimaryEmailChange`, capability-gated SSO guidance, `PostRecoveryCooldownBanner`). |
| `src/ui/SecuritySettingsScreen.tsx` | `Settings › Security` screen hosting `PasswordChangeSection`, `ForgotPasswordInSessionFlow`, and `PostRecoveryCooldownBanner`. |

### Modified Files
| File | Change |
| --- | --- |
| `src/core/ConcordApi.ts` | Extend `ApiError` with allowlisted `details`; add `onAccountInRecovery` hook; byte-bounded 64 KiB reader on `/auth/ws-ticket` `403`; add `sendSecondaryMfaCode`, `sendForgotPasswordEmailCode`, `beginPrimaryEmailChange`, `confirmPrimaryEmailChange`, `changePassword`; parse optional recovery/SSO fields in `getMe()`. |
| `src/core/MobileWebSocketClient.ts` | Trigger `enterAccountRecoveryLockdown(apiBase)` on `openAttempt` receiving `403 account_in_recovery`. |
| `src/state/session.ts` | Add `Stage` variant `{ kind: 'in_recovery'; hasActiveSession: boolean; portalUrl: string | null }`; register `enterAccountRecoveryLockdown`; capture `{ server, userId }` before clearing state to wipe Keychain biometric identity; map new error codes in `API_ERROR_MESSAGES`; add `completePasswordChange(...)` / fail-closed ambiguous failure handling; honor `getMe()` recovery/cooldown fields on restore. |
| `src/stores/resetAll.ts` | Call `useAccountRecoveryStore.getState().reset()`. |
| `src/stores/profileStore.ts` | Add optional `authProvider`, `hasPassword`, `pendingEmail`, `accountInRecovery`, `postRecoveryCooldownUntil`. |
| `App.tsx` | Render `<AccountRecoveryModeScreen />` when `stage.kind === 'in_recovery'` (structurally unmounting `<Home />` / WS / `AppLockOverlay`). |
| `src/ui/YouTab.tsx` | Make `'Account'` row pressable and add `'Security'` row; show compact `PostRecoveryCooldownBanner` when cooldown is active. |
| `src/ui/SignIn.tsx` | Trigger recovery lockdown on `403 account_in_recovery` and show post-recovery re-login notice when redirected back. |
| `CHANGELOG.md` | Add entry under `[Prerelease] › ### Added` in the same PR. |

## Waves

### Wave 1 — Foundation & Pure Primitives (parallel)
1. **Track 1A (Contracts & Stores):**
   - `src/core/accountAuthContracts.ts`
   - `src/utils/recoveryPortalUrl.ts`
   - `src/stores/accountRecoveryStore.ts`
   - `src/hooks/useActivePostRecoveryCooldown.ts`
   - `src/stores/resetAll.ts`
   - `src/stores/profileStore.ts`
2. **Track 1B (E2EE Password Change Orchestration):**
   - `src/e2ee/passwordChange.ts`
3. **Track 1C (Pure UI Primitives):**
   - `src/ui/components/SecondaryMfaStep.tsx`
   - `src/ui/components/PostRecoveryCooldownBanner.tsx`
   - `src/ui/AccountRecoveryModeScreen.tsx`

### Wave 2 — API, Session Lockdown & Settings Screens (after Wave 1)
1. **Track 2A (API & Lockdown Gate):**
   - `src/core/ConcordApi.ts`
   - `src/core/MobileWebSocketClient.ts`
   - `src/state/session.ts`
   - `App.tsx`
   - `src/ui/SignIn.tsx`
2. **Track 2B (Account & Security Settings Screens):**
   - `src/ui/components/PasswordChangeSection.tsx`
   - `src/ui/components/ForgotPasswordInSessionFlow.tsx`
   - `src/ui/AccountSettingsScreen.tsx`
   - `src/ui/SecuritySettingsScreen.tsx`
   - `src/ui/YouTab.tsx`

### Wave 3 — Tests, Security Review & Docs
1. **Jest tests under `src/__tests__/`:**
   - `accountAuthContracts.test.ts`
   - `recoveryPortalUrl.test.ts`
   - `accountRecoveryStore.test.ts`
   - `useActivePostRecoveryCooldown.test.tsx`
   - `passwordChange.test.ts`
   - `SecondaryMfaStep.test.tsx`
   - `AccountRecoveryModeScreen.test.tsx`
   - `AccountSettingsScreen.test.tsx`
   - `SecuritySettingsScreen.test.tsx`
   - Session lockdown regression tests (`403 account_in_recovery` from `ConcordApi`, `/auth/ws-ticket`, `MobileWebSocketClient`, `SignIn`).
2. **Docs:** `CHANGELOG.md` under `[Prerelease] › ### Added`.
3. **Pre-PR verification:** `npm run lint`, `npm run typecheck`, `npm test`, and read-only `security-reviewer` pass.

## Verification Checklist
- [ ] `npm run lint` exits 0 with 0 warnings.
- [ ] `npm run typecheck` exits 0.
- [ ] `npm test` exits 0 (`test:dependency-compat` + Jest).
- [ ] No hardcoded secrets, no plaintext passwords in stores/logs, no `new URL(...)` in recovery URL builder.
- [ ] SonarCloud `Concord-Voice_Mobile` Quality Gate passes (`new_coverage >= 80%`, `0` code smells/bugs/vulnerabilities).
- [ ] Zero private repo names, private issue numbers, or private paths in code/docs/`CHANGELOG.md`.
