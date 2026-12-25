# Mobile architecture

Concord Voice Mobile is a React Native client for iOS and Android. It connects to the Concord Voice control plane. An existing account can read direct messages (DMs), send text replies, and open received attachments. The app has no calling screen or connection to the media plane.

The [system guide for this revision](https://github.com/Concord-Voice/.github/blob/b34cc002e721b713df2d8bb729ff02699f733691/docs/architecture.md) describes the server and desktop design. The [architecture page](https://concordvoice.com/architecture/) links to the current overview.

## Components

| Component | Responsibility |
| --- | --- |
| [App entry point](../App.tsx) | Restores a session and selects the sign-in, multi-factor authentication (MFA), or Home screen. |
| [Screens](../src/ui) | Show existing conversations, unread counts, message text, and attachments. Users can log out from the You tab. Servers and Alerts show placeholders. |
| [Session store](../src/state/session.ts) | Owns the authentication stage, current API client, and native identity handle. It manages biometric resume and session cleanup. |
| [Control-plane client](../src/core/ConcordApi.ts) | Calls the REST API under `/api/v1`. It manages tokens, attestation, DM history, file requests, and socket tickets. |
| [DM socket](../src/core/DmSocket.ts) | Subscribes to DM events and matches send requests to server acknowledgments (legacy single-conversation view until UI migration). |
| [Multiplexed WS client](../src/core/MobileWebSocketClient.ts) | Session-scoped WebSocket client over `app://concord-mobile` with Zod 4 (`jitless`) frame validation, `#2270` overload cooldown, `auth_renew`, heartbeat, tracked resubscriptions, and correlated send waiters. |
| [Shared protocol & helpers](../src/protocol) | Pure-TS ports of the 91-event wire contract (`wsEvents.ts`), voice policy modules, ADR-0051 context codec (`nonmediaContext.ts`), and typed E2EE errors. Zero secret key bytes or WebCrypto runtimes enter JavaScript. |
| [Portable Zustand stores](../src/stores) | Domain stores (`chatStore`, `dmStore`, `friendStore`, `serverStore`, `channelStore`, `memberStore`, `permissionStore`, `unreadStore`, `draftMessageStore`, `savedGifsStore`) with Zod-validated persistence and `resetAllStores()` wired to sign-out and session expiry. |
| [Conversation](../src/state/conversation.ts) | Owns one open conversation. It merges history with live events and releases key handles when the chat closes. |
| [Crypto bridge](../src/ConcordCrypto.ts) | Calls the native module. JavaScript receives opaque handles for unwrapped keys and plaintext for display. |
| [Native module](../native/ConcordCrypto) | Encrypts and decrypts messages, decrypts files, and manages platform storage. |

## Sign-in and local storage

The user enters a server address, email address, and password. The client accepts HTTPS and permits HTTP only for local development hosts. It sends its machine identifier with requests. When available, it includes the app version and platform for the server's minimum-version check.

The server can request an authenticator code, backup code, or emailed code. The app offers the methods the account supports. An account that requires a passkey cannot complete this screen.

After authentication, the server returns a salt, a key derivation method, and a wrapped identity key. The native module uses Argon2id and the password to decrypt the identity key. If decryption fails, the app tries to end the new server session. Accounts with older key formats require another client.

On iOS, the app keeps the identity in a device-only Keychain item. Reading it requires the enrolled Face ID or Touch ID. A separate Keychain item holds the saved session after the first device unlock. On supported physical devices, App Attest can answer a server challenge. The client then retries the request.

On Android, the app writes the encrypted identity outside backups. A hardware-backed Keystore key requires a strong biometric for each use. A separate Keystore key protects the saved session. The Android client reports its platform and version. It has no attestation module.

The saved session contains the server address, machine identifier, refresh token, session identifier, and user identifier. On resume, the app opens the identity and uses the refresh token to renew the session. If biometric storage fails, the user can continue the current session and sign in again later. At logout, the app requests server revocation and local cleanup. It reports a failure to delete the saved sign-in.

The JavaScript bundle is part of the trust boundary. It handles passwords and displayed text. It can also ask native code to wrap a conversation key for a supplied public key. See the [iOS Keychain code](../native/ConcordCrypto/Sources/ConcordKeychain.swift) and the [Android vault](../native/ConcordCrypto/android/src/main/java/com/concordvoice/crypto/ConcordVault.kt).

## Open a conversation

1. The Messages tab requests the user's conversations over HTTPS.
2. The selected conversation requests a ticket and opens the control-plane WebSocket.
3. The socket sends the origin `app://concord-mobile`. The server must allow this origin.
4. The client subscribes before it requests the newest history page. Live events can arrive during that request.
5. The client requests the user's wrapped key for each required key version, also called an epoch.
6. Native code uses the RSA identity key to unwrap each conversation key with RSA-OAEP. It decrypts message text with AES-256-GCM.
7. The client merges the history and live messages by message identifier. An unreadable message stays visible with an explanation.
8. For a reply, native code encrypts the text under the current conversation key. The socket waits for the server acknowledgment.

The conversation keeps handles for open epochs. After another client starts a rotation, a readable peer message under the newer epoch confirms that key for sending. If the socket drops, the user reopens the conversation. A server overload response can delay that attempt across all conversations in the same session.

See the [WebSocket origin](../src/core/socket.ts), the [reconnect rules](../src/core/wsEventBudget.ts), and the [conversation tests](../src/__tests__/conversation.test.ts).

## Open an attachment

The control-plane client prepares the download URL and authorization headers. The native module downloads encrypted bytes over HTTPS. The conversation selects the file's key epoch from `X-File-Key-Version` or uses the current key when the header is absent. Native code decrypts supported legacy files and chunked version 2 and 3 files into the app's temporary attachment directory.

The screen receives a local file URI. It can also request a bounded text preview. It never needs the full encrypted download in JavaScript. The cache reuses files within the same conversation and session. Cleanup runs at launch, logout, and session expiry. Saving or sharing a file gives the destination its own copy.

Photos and videos can appear inline. Animated content respects the account's GIF preference and the phone's reduced-motion setting. iOS offers Quick Look for supported documents. Android offers system share and save actions. See the [chat screen](../src/ui/Chat.tsx) and the [shared file test vectors](../native/ConcordCrypto/Tests/attachment-vectors.json).

## Platform and delivery limits

The iOS deployment target is 16.0. The minimum Android API level is 26. The native validation workflow builds the iOS simulator app and the unsigned Android release app. Runtime probes exercise the native crypto bridge on a simulator and an emulator. Each run records the OS versions it tested. Physical-device behavior needs its own tests.

The user interface supports the newest page of existing DMs. New conversations, older pages, attachment uploads, channel chat, push notifications, and voice or video calls remain outside this implementation. The proposed framework decision records separate research on calls and background behavior.

See the [iOS target](../ios/Podfile), [Android SDK settings](../android/build.gradle), [native validation workflow](../.github/workflows/mobile-native.yml), and [framework decision](adr/0047-mobile-client-framework-and-native-boundaries.md).
