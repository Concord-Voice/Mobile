# Shared Protocol, Multiplexed WebSocket Client & Portable Stores — Design Spec (Issue #194)

**Issue:** https://github.com/Concord-Voice/Mobile/issues/194 (Part of Epic #193)
**Date:** 2026-12-25
**Status:** Approved (`Dynamic` / `On-the-Loop`)

## Problem

Mobile currently uses a single-DM, non-reconnecting WebSocket (`src/core/DmSocket.ts`) and ad-hoc component state. This blocks multi-conversation updates, server/channel chat, presence, typing indicators, voice signaling, and downstream Beta screens (#195–#203). In addition, `.claude/repo-config.json` defines no `.review_agents.patterns[]`, so `frontend-reviewer` and `e2ee-reviewer` do not auto-fire on Mobile PRs.

## Design Goals

1. **Share pure-TS protocol and framing contracts without nested workspace symlinks.** `scripts/security/reject-package-manager-config.sh` allowlists `package.json` paths and forbids symlinks. Porting pure-TS modules under `src/` (with upstream source notes) avoids workspace violations and keeps CI green.
2. **Hermes-safe Zod 4 validation.** Call `z.config({ jitless: true })` once in `src/protocol/initZod.ts` before building schemas so Zod 4 never relies on `new Function` in React Native Hermes. Provide a pure-TS UTF-8 codec (`src/utils/utf8.ts`) so byte-length and ADR-0051 context encoding do not rely on browser `TextEncoder`/`TextDecoder`.
3. **Preserve Threat Model Objectives #1–#2.** Zero secret key bytes enter JS. Exclude `@concord-voice/e2ee-client`'s `hash-wasm`/WebCrypto runtime (`crypto.ts`, `mediaEncryption.ts`, `attachmentCrypto.ts`). Port only pure framing, error, and GF(256) helpers.
4. **Backward compatibility.** Keep `src/core/DmSocket.ts`, `src/state/conversation.ts`, `src/ui/Home.tsx`, and `src/ui/Chat.tsx` intact and green while downstream issues migrate UI screens.

## Architecture

- **`src/protocol/`** — `initZod.ts`, `wsEvents.ts` (91 Zod wire schemas: 87 subscriber + 4 envelope events + `scrubZodIssues`), `audioQualityTiers.ts`, `fecHeadroom.ts`, `remoteVideoLayerPolicy.ts`, `nonmediaContext.ts`, `e2eeErrors.ts`.
- **`src/types/`** — `server.ts`, `chat.ts`, `auth.ts` (pure TS, decoupled from browser stores).
- **`src/utils/`** — `utf8.ts`, `uuid.ts`, `redactError.ts`, `base64url.ts`, `shamir.ts`, `dm.ts`, `dmThreadName.ts`, `gifEnvelope.ts`, `mentions.ts` (with tiny pure-TS msgpack encoder for `MentionAddendum`), `messageCharLimit.ts`, `messagePreview.ts`, `messageSanitizer.ts`, `linkPreview.ts`, `renderableMarkdown.ts`, `permissions.ts`, `roleHierarchy.ts`, `colorMath.ts`, `schemeColors.ts`.
- **`src/core/MobileWebSocketClient.ts` + additive `ConcordApi` hooks** — Session-scoped multiplexed WebSocket over `src/core/socket.ts` (`Origin: app://concord-mobile`, `?voice_roster_v2=1`), ticket validation & 5 s cache, `WebSocketEventSchema.safeParse` dispatch with `wireViolationCount`, `#2270` `WsReconnectGate` (`1013` strict `retry_after_ms=100..30000` surviving same-login refresh), exponential backoff + full jitter (1 s→30 s, max 10), 30 s heartbeat, in-band `auth_renew` (5 s ack, 11 s retry), terminal halt on `403 CLIENT_VERSION_TOO_OLD`, tracked resubscriptions on `connection_ready`, and correlated send waiters rejecting only matching waiters on `ws_rate_limited`/`message_storage_capacity` (no auto-replay).
- **`src/stores/`** — `storage.ts` (`createValidatedStorage` with Zod validation on hydrate), `chatStore.ts`, `dmStore.ts`, `friendStore.ts`, `serverStore.ts`, `channelStore.ts`, `memberStore.ts`, `permissionStore.ts`, `unreadStore.ts`, `draftMessageStore.ts`, `savedGifsStore.ts`, and `resetAll.ts` wired into `src/state/session.ts` sign-out and expiry.
- **`.claude/repo-config.json`** — Add `.review_agents.patterns[]` routing `src/ui/**` → `frontend-reviewer` and `native/**`, `src/ConcordCrypto.ts`, `src/protocol/**`, `domain: e2ee` → `e2ee-reviewer`.

## Dependencies

- Single new runtime dependency: `zod@^4.6.7` (MIT, matches Desktop & Self-Hosted; no native CocoaPods/Gradle impact).
- References: Context7 `zod` `/colinhacks/zod` v4.6.7 (`https://zod.dev/v4`, `https://zod.dev/compile`) and `zustand` `/websites/zustand_pmnd_rs` (`https://zustand.docs.pmnd.rs/reference/middlewares/persist.html`).

## Verification

- Jest unit suites: `wsEvents.test.ts`, `mobileWebSocketClient.test.ts`, `portableUtils.test.ts`, `stores.test.ts` plus all existing Mobile tests.
- Gates: `npm test`, `npm run lint`, `npm run typecheck`, `scripts/security/check-pin-exceptions.mjs .`, `scripts/security/reject-package-manager-config.sh`, `test_mobile_notice.py`, `verify-changelog.sh`.
