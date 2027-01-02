# Mobile#244 — Account Email/Password Update Flows & Account Recovery Mode Design Spec

- **Issue:** `Concord-Voice/Mobile#244` (final child of `Concord-Voice/Hosted#4818`)
- **Milestone:** `v1.1.0`
- **Labels:** `release: 1.0`, `area: mobile`, `domain: authorization`, `risk: security`, `type: feature`
- **Status:** Draft — awaiting Phase 2 Plan Gate approval
- **Date:** 2027-01-01

## 1. Goal

Bring iOS and Android (`Concord-Voice/Mobile`) to parity with Desktop for:

1. **`Settings › Account` primary email update** — password/SSO re-auth, MFA, optional risky-device secondary MFA, pending email verification code (`begin` → `confirm`), leaving the old primary email active until verified.
2. **`Settings › Security` password update** — atomic split-credential E2EE key re-wrap (`POST /users/me/password`), optional risky-device secondary MFA, and in-session **Forgot Password** flow (supplemental email code/MFA + full E2EE reset or recovery-key path, forcing fresh re-login).
3. **24h Recovery Window & `In Recovery` fail-closed lockdown** — immediate WebSocket retirement, E2EE key clearing, store wipe, root `App.tsx` unmount of `<Home />` / `MobileWebSocketClient` / `AppLockOverlay`, and HTTPS-validated Recovery Portal handoff (`Linking.openURL` + selectable/copyable URL fallback).
4. **72h `Post-Recovery` cooldown UX** — deadline-aware countdown banner disabling email/password mutations across the app until expiry, plus clean re-login notice.
5. **Google & Apple SSO adaptations** — detect SSO-only accounts (`hasPassword === false` / Google or Apple provider) and capability-gate native SSO/WebAuthn step-up behind existing JS stubs with clear fallback UX.

## 2. Backend Contract Grounding (`Self-Hosted` `#936`/`#937`/`#938`)

All `ConcordApi` paths are relative to `this.base` (which already includes `/api/v1`):

| Action | Method & Path | Notes |
| --- | --- | --- |
| Send secondary MFA code | `POST /users/me/account-change/secondary-mfa/send` | Returns `{ sent, method, expires_at, retry_after }` (`retry_after` RFC3339 string). |
| Begin primary email change | `POST /users/me/email/begin` | Uses `new_email`, derived auth proof (`password`), optional `secondary_mfa`. Returns `{ change_id, ... }`. |
| Confirm primary email change | `POST /users/me/email/confirm` | Uses `change_id`, `code`. Old email remains active until HTTP 200. |
| Forgot-password email code | `POST /users/me/password/forgot/send-code` | Returns `{ challenge_id, masked_email, expires_at }`. |
| Change / forgot password | `POST /users/me/password` | Atomic split-credential re-wrap on change; `forgot_password: true` + `e2ee_reset: true` + `acknowledge_data_loss: true` + fresh RSA-4096 `public_key` when resetting. |

### Error codes normalized in `src/core/accountAuthContracts.ts`

Accept both `code` and `error_code` on JSON error envelopes:

- `403 account_in_recovery` — triggers immediate global fail-closed lockdown.
- `409 account_recovery_in_progress` — blocks mutation and refreshes/enters recovery lockdown.
- `403 post_recovery_cooldown` (`cooldown_until` / `cooldown_ends_at` / `Retry-After`) — activates 72h cooldown banner and disables mutations.
- `403 secondary_mfa_required` — opens `SecondaryMfaStep` preserving local form state.
- `403` / `409 secondary_mfa_not_ready` — inline wait/resend guidance honoring `retry_after`.
- `400` / `401` / `403 secondary_mfa_invalid` — clears code input and keeps step open for retry.
- `403 sso_reauth_required` — guides user to re-authenticate with Google/Apple (or web portal while native bridge is unavailable).
- `403 sso_reauth_not_allowed` — explains the action cannot use password reauth on mobile.

### WebAuthn step-up purposes

- `'account.password_change'`
- `'account.password_change_secondary'`
- `'account.password_forgot_supplemental'`
- `'account.email_change_secondary'`

## 3. Proposed Design Decisions (D1–D6) for User Approval

- **D1 — Dedicated in-memory `accountRecoveryStore.ts` + root `App.tsx` gate.**
  Keep recovery state strictly in memory (never persisted to AsyncStorage/Keychain) and separate from `securityStore.ts` (App Lock). Add `{ kind: 'in_recovery'; hasActiveSession: boolean; portalUrl: string | null }` to `Stage` in `src/state/session.ts` so `App.tsx` structurally unmounts `<Home />`, `MessagesTab`, `Chat`, `MobileWebSocketClient`, and `AppLockOverlay` during Account Recovery Mode.
- **D2 — Local-state navigation from `YouTab.tsx`.**
  Make the existing `'Account'` row in `src/ui/YouTab.tsx` pressable and add a `'Security'` row, opening `AccountSettingsScreen` / `SecuritySettingsScreen` using Mobile's existing local-state navigation pattern (no new navigation library).
- **D3 — Capability-gate Google/Apple SSO & WebAuthn step-up behind existing native stubs (zero native edits in `#244`).**
  `src/core/sso.ts` (`NativeModules.ConcordSsoModule`) and `src/core/passkey.ts` (`NativeModules.ConcordPasskeyModule`) currently return `false` when the native module is absent. This PR wires the capability-gated UI/API checks and clear fallback UX directing SSO/passkey-only users to complete re-auth in the web Recovery Portal / Desktop rather than adding Swift/Obj-C/Kotlin bridge modules, entitlements, and OAuth client IDs in `#244`.
- **D4 — Structured, field-allowlisted `ApiError.details` in `src/core/ConcordApi.ts`.**
  Extend `ApiError` with an allowlisted `details` object (`cooldown_until`, `secondary_challenge_id`, `secondary_methods`, `webauthn_purpose`, `backup_emails`, `phone_mfa`, `retry_after`, `portal_url`) without leaking raw server text into `Error.message` or logs.
- **D5 — Centralized `enterAccountRecoveryLockdown(apiBase)` registered once from `src/state/session.ts`.**
  Triggered fail-closed from `ConcordApi` (`request`, `e2eeRawRequest`, `wsTicket`), `MobileWebSocketClient` (`openAttempt`), and `SignIn.tsx`.
- **D6 — Shared deadline-aware `useActivePostRecoveryCooldown(cooldownUntil)` hook.**
  Recomputes on initial mount (`Date.now()`), schedules a `setTimeout` for the deadline, and recomputes when `AppState` returns to `'active'`.

## 4. Security & Reliability Invariants

1. **No plaintext passwords in Zustand, storage, or logs.** Passwords stay in component `useState` and are cleared on submit, cancel, unmount, or App Lock.
2. **Lockdown transition ordering (`account_in_recovery`):**
   1. Capture `{ server, userId }` before clearing `origin`/`stage` so `deleteIdentity(account)` reliably wipes Keychain/Keystore biometric entries.
   2. `api.wsReconnect.retire()`.
   3. `e2eeService.clearKeys()`.
   4. `resetAllStores()` (wipes chat, DM, profile, drafts, link previews, lock state).
   5. `useAccountRecoveryStore.getState().enterRecovery({ hasActiveSession, portalUrl })` (**after** `resetAllStores()` so `portalUrl` survives).
   6. Transition root `stage` to `{ kind: 'in_recovery', hasActiveSession, portalUrl }` and clear `identity`, `preferencesKeyHandle`, `canUnlockWithPassword`.
   7. Best-effort `releaseAll()` + `clearAttachments()`.
3. **RN/Hermes URL safety:** `src/utils/recoveryPortalUrl.ts` (`buildRecoveryPortalUrl`) reuses `parseStrictUri` from `src/core/ssoCallback.ts` instead of `new URL(...)`, rejecting control chars, backslashes, userinfo, bare `?`/`#`, and non-`http(s)` schemes, and requiring `https:` for non-loopback hosts. Always renders a selectable URL + copy-URL fallback.
4. **Byte-bounded `/auth/ws-ticket` `403` parsing:** Feature-detect `getReader()` (64 KiB cap), fall back to `response.text()` with UTF-8 byte check (`src/utils/utf8.ts`), then `response.json()` for Jest mocks.
5. **Generation-fenced screens:** `AccountSettingsScreen` and `SecuritySettingsScreen` fence async calls by `{ api, identity, preferencesKeyHandle, accountId }` plus a synchronous `useRef` busy guard (matching `EncryptionKeysScreen.tsx`).
6. **Fail-closed ambiguous password change:** On ambiguous transport failure during `POST /users/me/password`, do not retain stale `passwordUnlock` / `identity`; force fresh unlock/re-login. Temporary `KeyHandle`s are always released in `finally`.
7. **Zero new runtime dependencies:** Reuses `react-native` (`Linking`, `AppState`, `Modal`, etc.), `zod` via `src/protocol/initZod.ts` (jitless Hermes-safe), `zustand`, `copyToClipboard`, and `src/e2ee/splitCredential.ts`.

## 5. Compatibility & Rollout

- Backward-compatible with older servers: new `getMe()` fields (`authProvider`, `hasPassword`, `pendingEmail`, `accountInRecovery`, `postRecoveryCooldownUntil`) are optional and default safely when absent.
- Zero new environment variables; portal URL derives from validated server `portal_url` or existing `api.apiOrigin`.
- Zero native Swift/Obj-C/Kotlin edits under D3.
