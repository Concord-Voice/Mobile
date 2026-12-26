# Issue #196 (PR 2 of 2): Pure-TS E2EE Orchestration, Blobs, Chunked Uploads & Recovery UI — Design Spec

**Issue:** `Concord-Voice/Mobile#196` (`Closes #196`, Part of Epic `#193`)  
**Scope:** PR 2 of 2 — Pure-TypeScript E2EE orchestration built exclusively on the native `KeyHandle` bridge merged in PR #206 (`ad9a70e`). Zero native, lockfile, manifest, or `src/ConcordCrypto.ts` edits.

## Goals & Invariants

1. **Zero raw key bytes or raw attachment bytes in JS:** All RSA private keys, channel keys, preferences keys, P-384 ECDH keys, and TDR session keys stay native behind opaque uppercase UUID `KeyHandle`s.
2. **Zero WebCrypto / JS crypto fallbacks:** Every cryptographic operation delegates to `src/ConcordCrypto.ts`.
3. **Zero protected path edits:** Touches only `src/core/ConcordApi.ts`, `src/e2ee/**`, `src/state/session.ts`, `src/ui/**`, `App.tsx`, `src/__tests__/**`, `CHANGELOG.md`, and `docs/`.
4. **Full Desktop parity for non-media E2EE orchestration:**
   - `e2eeService.ts`: channel/DM key fetch with dedup, strict 512-byte wrap shape validation + bounded single refetch, `Retry-After` finite parsing, server-authoritative epoch watermark (`onKeyRotation`), `decryptEpochOne` fallback + `epochOneFailure`, dormant ADR-0051 `m1:`/`b1:` dispatch, `createChannelKeys`, `wrapKeyForMember`, `rotateChannelKey` (500-member batching, `wrapped_key_versions`, `409 current_version` → `E2EEEpochClaimStaleError`, `409 stale_recipients` abort), `rotateDMKey`, paginated `processPendingKeyRequests`, `invalidateChannelKey`, and terminal `revokeChannelAccess` (`NOT_MEMBER`).
   - `blobTransport.ts`: encrypted sync transport for all 5 Desktop blob domains (`user_preferences`, `saved_gifs`, `friend_organization`, `presence_override_preferences`, `link_preview_policy`) with fail-closed reads and CAS rotation fetch.
   - `attachmentUploadSession.ts`: two-phase streaming chunked upload coordinator over `prepareAttachmentUpload` → `encryptAttachmentChunk` → `assertKeyCurrent()` → `uploadAttachmentChunk` with `410` single restart, `409` missing-part repair, `DELETE` cancel, and guaranteed `disposeAttachmentUpload`.
   - `trustedDeviceRecovery.ts`: exact TDR v2 13-element canonical transcript, strict wire validation, `listDeviceRecoveryRequests`, `RequesterDeviceRecoveryAttempt`, and `ResponderDeviceRecoveryAttempt` holding only native handles.
   - `recoveryKeyCeremony.ts`: Base58 recovery key generation/wrap/commit (`PUT /mfa/recovery-key`) and recovery unwrap/rewrap (`POST /auth/recovery/reset-password`).
   - `session.ts` + UI: PBKDF2 legacy unlock + Argon2id upgrade flow (`PUT /users/me/keys`), v2 biometric persistence (`persistIdentityWithPreferences` / `loadIdentityWithPreferences`), `EncryptionKeysScreen.tsx` reachable from `YouTab.tsx`, and `RecoveryReset` tabs in `AuthScreens.tsx` for Recovery Key, Trusted Device, and Reset Account Keys.
