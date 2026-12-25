# Shared Protocol, Multiplexed WebSocket Client & Portable Stores — Implementation Plan (Issue #194)

**Spec:** `docs/superpowers/specs/2026-12-25-194-shared-protocol-ws-stores-design.md`
**Branch:** `feature/194-shared-protocol-ws-stores`

## Tasks

1. **Branch, config, and `zod` dependency**
   - Create branch `feature/194-shared-protocol-ws-stores`.
   - Add `zod@^4.6.7` to `package.json`, install, refresh `NOTICE.md` if needed.
   - Add `.review_agents.patterns[]` in `.claude/repo-config.json`.
   - Commit spec and plan.

2. **Protocol schemas, voice policy, and pure E2EE helpers**
   - `src/utils/utf8.ts` (strict/fatal pure-TS UTF-8 encode/decode/byteLength)
   - `src/protocol/initZod.ts` (`z.config({ jitless: true })`)
   - `src/protocol/wsEvents.ts` (91 Zod schemas + `scrubZodIssues`)
   - `src/protocol/audioQualityTiers.ts`, `src/protocol/fecHeadroom.ts`, `src/protocol/remoteVideoLayerPolicy.ts`
   - `src/protocol/nonmediaContext.ts`, `src/protocol/e2eeErrors.ts`
   - `src/utils/base64url.ts`, `src/utils/shamir.ts`

3. **Portable Desktop types and pure-TS utilities**
   - `src/types/server.ts`, `src/types/chat.ts`, `src/types/auth.ts`
   - `src/utils/{uuid,redactError,dm,dmThreadName,gifEnvelope,mentions,messageCharLimit,messagePreview,messageSanitizer,linkPreview,renderableMarkdown,permissions,roleHierarchy,colorMath,schemeColors}.ts`

4. **Multiplexed `MobileWebSocketClient` and `ConcordApi` hooks**
   - Additive `wsUrl(ticket, { voiceRosterV2 })`, `accessToken`, `authGeneration`, `onTokenRefreshed`, ticket validation on `src/core/ConcordApi.ts`.
   - `src/core/MobileWebSocketClient.ts` preserving `#2270` `WsReconnectGate`, `auth_renew`, heartbeat, resubscription, terminal `403 CLIENT_VERSION_TOO_OLD`, and correlated send waiters.
   - Wire `api.wsReconnect.retire()` on sign-out/expiry in `src/state/session.ts` (`MobileWebSocketClient.disconnect()` will be wired when UI screens adopt the client in #195–#199).

5. **Portable Zustand stores and validated persistence**
   - `src/stores/storage.ts` (`createValidatedStorage` with Zod schema validation).
   - 10 domain stores + `src/stores/resetAll.ts`.
   - Wire `resetAllStores()` into `src/state/session.ts` sign-out and expiry.

6. **Tests (`@test-writer` subagent, isolated D3)**
   - `src/__tests__/wsEvents.test.ts`
   - `src/__tests__/mobileWebSocketClient.test.ts`
   - `src/__tests__/portableUtils.test.ts`
   - `src/__tests__/stores.test.ts`

7. **Docs, validation, review, PR, CI, and bot reviews**
   - Update `docs/architecture.md`.
   - Run `npm test`, `npm run lint`, `npm run typecheck`, pin-exception, package-manager guard, notice tests, native probe runner tests, and `verify-changelog.sh`.
   - Dispatch `security-reviewer`, `code-reviewer`, and `docs-reviewer`; address any findings.
   - Commit with `Changelog-Exempt:` trailer, push, open draft PR, sync metadata, wait for CI & ready flip & bot reviews, stop at Phase 8 gate.
