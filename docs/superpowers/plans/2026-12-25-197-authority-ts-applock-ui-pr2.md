# Implementation Plan — Issue #197 PR 2 of 2

**Branch:** `feature/197-authority-ts-applock-ui` (from `origin/main` `8b02b88`)  
**Links:** `Closes #197`, `Part of #193`

1. Branch + spec/plan docs + 2 Codex P2 native fixes (`AtomicFile` `.bak` recovery, `releaseAll()` cross-queue serialization).
2. Port 24 Desktop `authority/` files to `src/authority/` over `AuthorityCryptoBackend` (`nativeBackend.ts`, `webcryptoBackend.ts`, pure-JS `bytes.ts`, `cloneDelegation` in `trust.ts`, handle-based wrap helpers in `wrap.ts`) + vendor `docs/design/account-key-authority-vectors.json`.
3. Add `src/authority/authorityService.ts` and optional `RecipientKeyGate` in `src/e2ee/e2eeService.ts`.
4. Add platform-aware Android Play Integrity handling in `src/core/ConcordApi.ts`.
5. Implement `src/stores/securityStore.ts`, `src/security/appLockController.ts`, and `lockSessionKeys` / `reunlockWithBiometrics` / `reunlockWithPassword` in `src/state/session.ts`.
6. Implement `src/ui/AppLockOverlay.tsx`, `src/ui/PrivacySafetyScreen.tsx`, wire `YouTab.tsx` and `App.tsx`.
7. Port all 573 parity vectors into `src/__tests__/authorityVectorsParity.test.ts` + add `authorityRuntimeAndGate.test.ts` & `appLockAndSecurityUi.test.tsx`. Update `docs/threat-model.md`, `docs/architecture.md`, `README.md`, `CHANGELOG.md`.
8. Local verification (`jest`, `eslint`, `typecheck`, probe tests), Phase 4 parallel reviews, Draft PR, CI watch, ready flip, Phase 8 final review stop.
