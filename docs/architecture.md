# Mobile architecture

Concord Voice Mobile is a React Native client for iOS and Android. It connects to the Concord Voice control plane. Users can register, sign in with multi-factor authentication, manage friends, start 1:1 direct messages (DMs), Notes to Self, and group DMs, send encrypted text replies, and open received attachments. The app has no calling screen or connection to the media plane.

The [system guide for this revision](https://github.com/Concord-Voice/.github/blob/b34cc002e721b713df2d8bb729ff02699f733691/docs/architecture.md) describes the server and desktop design. The [architecture page](https://concordvoice.com/architecture/) links to the current overview.

## Components

| Component | Responsibility |
| --- | --- |
| [App entry point](../App.tsx) | Restores a session and selects Welcome/Login, Registration, Recovery, multi-factor authentication (MFA), or the Home navigation shell using the active theme. |
| [Screens & components](../src/ui) | 4-theme prototype design system (`theme.ts`), reusable primitives (`components/`), Auth/Onboarding flows (`SignIn.tsx`, `AuthScreens.tsx` with Recovery Key, Trusted Device, and Reset Keys modes), bottom tabs (`Messages`, `Servers`, `Alerts`, `You`), `MessagesTab.tsx` (1:1 DM, Notes-to-Self, Group DM list with live decrypted previews via `dmPreviewCache` and Hide), `NewDmModal.tsx`, `CreateGroupModal.tsx`, `GroupInfoSheet.tsx` (rename, add/remove members, roles, leave, delete), `FriendsView.tsx` (Online, All, Pending, Add Friend), collapsible server folders (`ServersTab.tsx`), partial edge-swipe/hamburger server drawer (`ServerDrawer.tsx`), Profile/You settings (`YouTab.tsx`), `EncryptionKeysScreen.tsx` (PBKDF2→Argon2id upgrade, Recovery Key ceremony, TDR v2 responder), and DM chat (`Chat.tsx`). |
| [Session store](../src/state/session.ts) | Owns the authentication stage (login, registration verification, recovery verification/MFA/key/device/reset), current API client, closure-scoped registration handles & TTL-bounded `pendingPassword`, `identity` & `preferencesKeyHandle`, `needsKeyUpgrade`, legacy PBKDF2 unlock + Argon2id upgrade, v2 biometric resume, and `e2eeService` init/cleanup. |
| [DM & friends services](../src/services) | `dmService.ts` (per-conversation serialized queue, enqueue-time lifecycle and mutation-version fencing, `429` `Retry-After` suppression, `ensureDmKey`, `ensurePersonalThreadKey`, `rotateDMKey` / `claimDMSuccessorEpoch` coordination, non-terminal hide vs terminal leave/delete), `friendService.ts` (lifecycle- and mutation-version-fenced friend hydration with bounded retry, requests, search, block), `dmPreviewCache.ts` (bounded tri-state preview cache with optional `MessageV1Context` forwarding), and `realtimeBridge.ts` (`attachRealtimeBridge` mapping WS DM, friend, presence, profile, and E2EE events into Zustand stores). |
| [Control-plane client](../src/core/ConcordApi.ts) | Calls the REST API under `/api/v1`. Manages tokens, platform-aware attestation (iOS App Attest & Android Play Integrity), ADR-0050 DPoP proofs, `e2eeRawRequest` (structured status/headers with 401/attestation retry), registration/resend, recovery (`code`/`token`, recovery key, trusted device, MFA, reset), key upgrade (`PUT /users/me/keys`), recovery key upload (`PUT /mfa/recovery-key`), profile, server list, rich DM/group/personal-thread and friends/search endpoints with UUID path guards, DM history, file requests, and socket tickets. |
| [Account-Key Authority v1](../src/authority) | Pure-TS Hermes-safe port of Desktop's Authority v1 verifier (`codec`, `chain`, `heads`, `ledger`, `wrap`, `devicerules`, `trust`, `status`, `authorityService`). Uses an injectable `AuthorityCryptoBackend` (`nativeAuthorityBackend` registered in `App.tsx`; `webCryptoAuthorityBackend` for the 573 pinned parity vectors). Fails closed on native `HEADTAMPERED`/`ROLLBACKREFUSED` errors and exposes a `RecipientKeyGate` hook on `e2eeService` (ready for control-plane status endpoint wiring). |
| [App lock & privacy](../src/security/appLockController.ts) | `AppLockController` (ignores `inactive`, native prompt depth + 2 s cooldown, 1.5 s transient background flicker grace, throttled inactivity timer, pre-auth/MFA exemption), `useSecurityStore`, `src/ConcordSecurity.ts`, in-window `AppLockOverlay.tsx` (preserves Android `FLAG_SECURE`), and `PrivacySafetyScreen.tsx` (App Lock, auto-lock timers, app-switcher privacy, attestation status, safety number & verified devices). |
| [E2EE orchestration](../src/e2ee) | Pure-TS parity layer over native `KeyHandle`s: `e2eeService.ts` (key fetch/dedup/cache-poison guard, epoch watermark, `m1:`/`b1:` dispatch, `rotateChannelKey`, `rotateDMKey`, paginated `processPendingKeyRequests`, terminal `NOT_MEMBER` revocation), `blobTransport.ts` (5 encrypted user blob domains), `attachmentUploadSession.ts` (streaming chunked upload coordinator with `assertKeyCurrent()`, `410` restart, `409` repair), `trustedDeviceRecovery.ts` (P-384 ECDH v2 transcript/requester/responder), and `recoveryKeyCeremony.ts`. |
| [SSO validator & native bridges](../src/core/ssoCallback.ts) | Pure-TS PKCE verifier, exact scheme/host/path, and single-use TTL-bounded `state` callback validator (`ssoCallback.ts`) plus capability-gated `sso.ts` and `passkey.ts` interfaces (no unverified deep-link registrations yet). |
| [DM socket](../src/core/DmSocket.ts) | Subscribes to DM events and matches send requests to server acknowledgments (legacy single-conversation view until UI migration). |
| [Multiplexed WS client](../src/core/MobileWebSocketClient.ts) | Session-scoped WebSocket client over `app://concord-mobile` with Zod 4 (`jitless`) frame validation, `#2270` overload cooldown, `auth_renew`, heartbeat, tracked resubscriptions, and correlated send waiters. |
| [Shared protocol & helpers](../src/protocol) | Pure-TS ports of the 91-event wire contract (`wsEvents.ts`), voice policy modules, ADR-0051 context codec (`nonmediaContext.ts`), and typed E2EE errors. Zero secret key bytes or WebCrypto runtimes enter JavaScript. |
| [Portable Zustand stores](../src/stores) | Domain stores (`chatStore`, `dmStore`, `friendStore`, `serverStore`, `channelStore`, `memberStore`, `permissionStore`, `unreadStore`, `draftMessageStore`, `savedGifsStore`), `securityStore`, in-memory `profileStore`, and Zod-validated `uiStore` (memory storage for theme/density prefs; never stored in Keychain/Keystore) with `resetAllStores()` wired to sign-out and session expiry. |
| [Conversation](../src/state/conversation.ts) | Owns one open conversation. It merges history with live events and releases key handles when the chat closes. |
| [Crypto bridge](../src/ConcordCrypto.ts) | Calls the native module. JavaScript receives opaque handles for unwrapped keys and plaintext for display. |
| [Native module](../native/ConcordCrypto) | Encrypts and decrypts messages, decrypts files, and manages platform storage. |

## Theme, fonts, and navigation shell

The client bundles `Droidiga.otf` (display) and `SourceSans.otf` (body) in `android/app/src/main/assets/fonts/` and `ios/ConcordVoice/Fonts/` (registered via `UIAppFonts` in `ios/ConcordVoice/Info.plist`). Full font licenses are preserved in `assets/fonts/LICENSES.md` and summarized in `NOTICE.md`. `src/ui/theme.ts` provides all four dark-first prototype themes (`Concord`, `Leviathan`, `Fox Den`, `Hacker`) with WCAG-audited contrast tokens and platform-mapped font names (`SourceSansPro-Regular` on iOS, `SourceSans` on Android).

`src/ui/Home.tsx` implements the bottom tab shell (`Messages`, `Servers`, `Alerts`, `You`), ambient E2EE hairline, `ConnectionBanner`, accessible `SkeletonList` loading states, and `EmptyState` views. `ServersTab.tsx` renders collapsible folders and standalone server cards; selecting a server opens `ServerDrawer.tsx` (`Channels` and `Members` tabs) via the header hamburger button or a 24px left-edge swipe gesture on the Home shell. `YouTab.tsx` provides profile display, status selection, 4-theme switching, message density toggling, settings rows, and log out. Theme and density preferences are stored in `uiStore` using Zod-validated memory storage and never touch the 6-field Keychain/Keystore session record.

## Sign-in, registration, recovery, and local storage

Registration checks the unchanged password against the server’s 12–128 UTF-8 byte limit and requires three of four ASCII character categories. The form collects the age confirmation and both policy choices separately. Changing the server clears the choices. The client uses the service’s published HTTPS policy links when available and identifies Concord Voice documents when it falls back to them. Existing accounts can still sign in with their original passwords.

The user enters a server address, email address, and password. The client accepts HTTPS and permits HTTP only for local development hosts. It sends its machine identifier with requests. When available, it includes the app version and platform for the server's minimum-version check.

The server can request an authenticator code, backup code, or emailed code. The app offers the methods the account supports. An account that requires a passkey cannot complete this screen.

After authentication, the server returns a salt, a key derivation method, and a wrapped identity key. The native module accepts Argon2id and legacy PBKDF2 (600,000 iterations, unlock-only) to decrypt the identity key; all new registrations and key upgrades (`PUT /users/me/keys`) use Argon2id exclusively, and a per-account KDF floor refuses PBKDF2 once Argon2id has been observed. If decryption fails, the app tries to end the new server session. Accounts with other key formats are refused.

On iOS, the app keeps the identity in a device-only Keychain item. Reading it requires the enrolled Face ID or Touch ID. A separate Keychain item holds the saved session after the first device unlock. On supported physical devices, App Attest can answer a server challenge. The client then retries the request.

On Android, the app writes the encrypted identity outside backups. A hardware-backed Keystore key requires a strong biometric for each use. A separate Keystore key protects the saved session. The Android client reports its platform and version, and includes a Play Integrity reflection bridge (`ConcordAttestModule.kt`) that degrades gracefully when unconfigured. Both platforms persist monotonic Account-Key Authority v1 heads in AES-256-GCM (with AAD) tamper-evident native storage (alternating A/B encrypted files in `Application Support/concord-authority/` paired with a Keychain `CommitHeader` and sealing key on iOS; `AtomicFile` with `.bak` recovery and Keystore AES-256-GCM sealing key on Android).

The saved session contains the server address, machine identifier, refresh token, session identifier, user identifier, and optional hardware `bindingKeyId` (ADR-0050 P-256 DPoP key ID). On resume, the app opens the identity and uses the refresh token to renew the session. Legacy PBKDF2 identities are not persisted until upgraded to Argon2id. If biometric storage fails, the user can continue the current session and sign in again later. At logout, the app requests server revocation and local cleanup. It reports a failure to delete the saved sign-in.

The JavaScript bundle is part of the trust boundary. It handles passwords and displayed text. It can also ask native code to wrap a conversation key for a supplied public key. See the [iOS Keychain code](../native/ConcordCrypto/Sources/ConcordKeychain.swift) and the [Android vault](../native/ConcordCrypto/android/src/main/java/com/concordvoice/crypto/ConcordVault.kt).

## Open a conversation

1. The Messages tab checks the active server's public capabilities and requests conversations over HTTPS. With `collectionPagesV1`, it follows opaque continuations until an explicit null, preserving server order even for a deferred preview. After four pages, the tab offers **Continue loading** if more rows remain. Each tap resumes at the saved cursor for up to four more pages. Cancelling or failing a refresh keeps the last complete authorized list. A legacy server uses its existing conversation response.
2. The selected conversation requests a ticket and opens the control-plane WebSocket.
3. The socket sends the origin `app://concord-mobile`. The server must allow this origin.
4. The client subscribes before it requests the newest history page. Live events can arrive during that request.
5. The client requests the user's wrapped key for each required key version, also called an epoch.
6. Native code uses the RSA identity key to unwrap each conversation key with RSA-OAEP. It decrypts message text with AES-256-GCM.
7. The client merges the history and live messages by message identifier. An unreadable message stays visible with an explanation.
8. For a reply, native code encrypts the text under the current conversation key. The socket waits for the server acknowledgment.

On compatible servers the newest history page includes reaction counts and the current user's selection. These sit outside the encrypted message body. The active conversation socket reconciles reaction events. Tapping a chip changes your reaction. **View reactions** opens a sheet without requesting people. Selecting an emoji requests one authorized page of people. The sheet keeps the people cursor separate from the symbol cursor and discards the list on dismissal or loss of access.

The conversation keeps handles for open epochs. After another client starts a rotation, a readable peer message under the newer epoch confirms that key for sending. If the socket drops, the user reopens the conversation. A server overload response can delay that attempt across all conversations in the same session.

See the [WebSocket origin](../src/core/socket.ts), the [reconnect rules](../src/core/wsEventBudget.ts), and the [conversation tests](../src/__tests__/conversation.test.ts).

## Open an attachment

The control-plane client prepares the download URL and authorization headers. The native module downloads encrypted bytes over HTTPS. The conversation selects the file's key epoch from `X-File-Key-Version` or uses the current key when the header is absent. Native code decrypts supported legacy files and chunked version 2 and 3 files into the app's temporary attachment directory.

The screen receives a local file URI. It can also request a bounded text preview. It never needs the full encrypted download in JavaScript. The cache reuses files within the same conversation and session. Cleanup runs at launch, logout, and session expiry. Saving or sharing a file gives the destination its own copy.

Photos and videos can appear inline. Animated content respects the account's GIF preference and the phone's reduced-motion setting. iOS offers Quick Look for supported documents. Android offers system share and save actions. See the [chat screen](../src/ui/Chat.tsx) and the [shared file test vectors](../native/ConcordCrypto/Tests/attachment-vectors.json).

## Platform and delivery limits

The iOS deployment target is 16.0. The minimum Android API level is 26. The native validation workflow builds the iOS simulator app and the unsigned Android release app. Runtime probes exercise the native crypto bridge on a simulator and an emulator. Each run records the OS versions it tested. Physical-device behavior needs its own tests.

The user interface supports 1:1 DM creation, Notes to Self, group DM creation and administration, friends management, cursor-paginated DM history (with safe pure-RN Markdown rendering via `MessageMarkdown.tsx`), live E2EE server text channel chat (`ChannelChatScreen.tsx`), invite-code server joining, RBAC-gated `ServerDrawer` with member roles/presence, and strictly in-memory global search (`GlobalSearchModal.tsx`). Attachment uploads, push notifications, and voice or video calls remain outside this implementation. The proposed framework decision records separate research on calls and background behavior.

See the [iOS target](../ios/Podfile), [Android SDK settings](../android/build.gradle), [native validation workflow](../.github/workflows/mobile-native.yml), and [framework decision](adr/0047-mobile-client-framework-and-native-boundaries.md).
