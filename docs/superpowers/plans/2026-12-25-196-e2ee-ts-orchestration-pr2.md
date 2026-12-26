# Issue #196 (PR 2 of 2): Implementation Plan

1. Branch `feature/196-e2ee-ts-orchestration` from `origin/main` (`ad9a70e`).
2. Extend `src/core/ConcordApi.ts` with `e2eeRawRequest`, `attachmentUploadHeaders`, `apiOrigin`/`apiBase` getters, rich `RecoveryVerifyResult`, `putRecoveryKey`, `recoveryResetPassword`, and `upgradeIdentityKeys`.
3. Implement `src/e2ee/`:
   - `e2eeService.ts`
   - `blobTransport.ts`
   - `attachmentUploadSession.ts`
   - `trustedDeviceRecovery.ts`
   - `recoveryKeyCeremony.ts`
4. Wire `src/state/session.ts` (`preferencesKeyHandle`, `needsKeyUpgrade`, legacy PBKDF2 unlock, v2 biometric persistence, `upgradeLegacyKeys`, `completeRecoveryWithKey`, `completeRecoveryWithDeviceHandle`, `e2eeService` init/clear).
5. Build prototype UI: `src/ui/EncryptionKeysScreen.tsx`, update `src/ui/YouTab.tsx`, `src/ui/AuthScreens.tsx`, and `App.tsx`.
6. Add Jest unit tests for every new module + UI flows, and update existing mocks.
7. Update `docs/architecture.md`, `docs/threat-model.md`, `CHANGELOG.md`.
8. Run Phase 4 reviews (`code-reviewer`, `security-reviewer`, `docs-reviewer`), fix findings, verify `lint`, `typecheck`, `jest --coverage`, `test:dependency-compat`, and probe tests.
9. Commit, push, open Draft PR (`Closes #196`), watch CI green, flip ready, wait 90s for bot reviews, stop at Phase 8 FINAL REVIEW.
