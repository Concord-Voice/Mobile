# Issue #196 (PR 1 of 2): Native Crypto Primitives, ADR-0051 v1, Attachment Upload & ADR-0050 DPoP — Implementation Plan

**Spec:** `docs/superpowers/specs/2026-12-25-196-e2ee-native-parity-pr1-design.md`  
**Branch:** `feature/196-e2ee-native-parity` (from `origin/main` `83bdba22`)  
**Scope:** PR 1 of 2 (`Refs #196`, Part of `#193`). Zero podspec, lockfile, or native manifest edits.

## Tasks

1. **Setup & test vectors** — Create branch `feature/196-e2ee-native-parity`, copy `trusted-recovery-v2-vectors.json` into Swift and Android test resources, write spec + plan.
2. **Swift native implementation** — Update `ConcordCrypto.swift`, `ConcordKeyStore.swift`, `ConcordKeychain.swift`, `ConcordCryptoModule.swift`, and `ConcordCryptoModule.m` with:
   - 21-case error enum parity
   - `validateUnicodeScalars`, `deriveArgon2idRaw` (empty-password safe), `derivePBKDF2`, preferences keys, AAD AES-GCM, legacy blobs
   - Production `ConcordNonmediaV1` engine (dormant readers + credential primitives)
   - `ConcordRecovery` (Base58 recovery key + TDR v2 P-384 ECDH X9.63)
   - `ConcordAttachment` v2/v3 streaming chunk encryption + dormant v4 reader + `ConcordAttachmentFiles` upload staging
   - 7-variant `ConcordKeyStore`, v1/v2 biometric vault bundle, `ConcordSessionBindingStore` (Secure Enclave P-256 DPoP)
   - 3rd `session` serial queue + `RCTInvalidating` cleanup
3. **Android Kotlin & JNI implementation** — Mirror Task 2 in `argon2_jni.c`, `ConcordCrypto.kt`, `ConcordKeyStore.kt`, `ConcordVault.kt`, `ConcordAttachments.kt`, and `ConcordCryptoModule.kt` (including DER→P1363 64-byte `R || S` converter and AndroidKeyStore TEE/StrongBox verification).
4. **Vector rewiring & native unit tests** — Rewire `NonmediaVectorTests.swift` and `NonmediaVectorInstrumentedTest.kt` to production APIs (preserving exact 2 test method names each); add `ConcordCryptoParityTests.swift`, `ConcordCryptoParityTest.kt`, and `ConcordAttachmentUploadTest.kt`.
5. **Typed TS bridge & ADR-0050 DPoP wiring** — Update `src/ConcordCrypto.ts` (preserving existing signatures), `src/core/ConcordApi.ts`, `src/state/session.ts`, `docs/threat-model.md`, and `CHANGELOG.md`.
6. **TS tests, local gates & Phase 4 reviews** — Add Jest tests in `src/__tests__/concordCryptoParity.test.ts` and `src/__tests__/dpopSessionBinding.test.ts`; run lint/typecheck/jest/runtime-probe-tests/security scripts; dispatch `security-reviewer`, `code-reviewer`, `docs-reviewer`; fix all findings.
7. **Push Draft PR 1 & CI** — Open Draft PR 1 of 2 (`Refs #196`), watch all CI checks (including iOS & Android native builds + SonarCloud), mark ready, check bot reviews, and hand back at Phase 8 Final Review.
