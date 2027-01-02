# Changelog

All notable changes to the Concord Voice mobile app for iOS and Android are
recorded in this file. The root `package.json` holds the app version, and
`scripts/sync-native-version.mjs` copies it into the Android `versionName` and
the iOS `MARKETING_VERSION`. The server and the desktop app have their own
versions and changelogs in the
[Self-Hosted](https://github.com/Concord-Voice/Self-Hosted) and
[Desktop](https://github.com/Concord-Voice/Desktop) repositories.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
The app is pre-alpha at 0.1.0. Until it is ready for a functional beta, each
release raises only the patch number (0.1.1, 0.1.2, and so on). The functional
beta is 0.2.0.
This file names the pending section `[Prerelease]`, not `[Unreleased]`, after
the release channel that ships it first.

To add an entry, write one line under the matching `###` category in
`[Prerelease]`: Added, Changed, Deprecated, Removed, Fixed, or Security. Start
the line with a bold area tag, such as `**Voice:**`. Mark a breaking change with
`**BREAKING**` after the tag. The category sets the recommended version bump:
Added, Deprecated and Removed suggest a minor, and the rest suggest a patch. A
**BREAKING** entry suggests a major (a minor before 1.0). Keep one summary of 1-3
sentences above the categories. Release notes lead with that summary.
Do not add a paragraph for each change. Edit the summary only when your change
belongs in it, and write it if the section has none. Do not edit the
`**N Total Changes**` line. The promoter recounts it when it cuts a release.

## [Prerelease]

Android now encrypts messages natively, so Android matches iOS: it signs you
in, keeps your session behind your fingerprint, and reads and sends end-to-end
encrypted direct messages.

### Added

- **Account:** Added Settings › Account primary email update and Settings › Security password update flows (with risky-device secondary MFA, in-session forgot-password reset, capability-gated SSO guidance, 72-hour post-recovery cooldown banners, and fail-closed Account Recovery Mode lockdown with validated recovery portal handoff).
- **Safety:** Added opt-in client-side policy violation reporting (`report/v1` + `msg-digest/v1`) with initiation-time local decryption, native 4096-bit RSA-PSS-SHA256 signing (`ConcordCrypto` on iOS and Android), explicit E2EE voluntary-disclosure consent, optional EXIF-stripped screenshot uploads with immediate temp-file cleanup, App Lock/background memory wiping, and fail-closed hiding on standalone self-hosted servers (`#243`).
- **Permissions:** Added WebSocket event schemas for `channel_permissions_updated`, `ownership_transferred`, and `ownership_transfer_reversed`, and wired live permission cache invalidation in `realtimeBridge.ts` on role, channel-permission, and ownership events.
- **Messages:** Added link previews. By default the app asks before it loads each one. Under Privacy & Safety you can also allow trusted sites or every site. Your phone fetches the page itself, so Concord's servers never see the link, and addresses on private networks are refused.
- **Messages:** The GIF picker now has Trending, Recent and Categories tabs, and shows KLIPY's logo. Recent appears only when your privacy settings share personalization with the GIF provider.
- **Appearance:** The app now uses Desktop's icons. Server icons, profile photos and banners load, and a logo with a transparent background sits on a light or dark backdrop that keeps it visible.
- **Messages:** Added encrypted attachment uploads in DMs and server text channels (native `PHPickerViewController`/`UIDocumentPickerViewController` on iOS and `ACTION_OPEN_DOCUMENT` on Android inside `ConcordCryptoModule`, streaming chunked v3 encryption via `attachmentUploadService.ts`, progress bar with cancel), sensitive native clipboard copy (`EXTRA_IS_SENSITIVE` on Android 13+, `localOnly` + 60s expiry on iOS) in `MessageActionSheet`, and native tap-to-open/share fallback for `.webm` videos on iOS.
- **Servers:** Added end-to-end encrypted server text channel chat (`ChannelChatScreen.tsx`, `channelService.ts`) with live WebSocket updates, cursor pagination, `SEND_MESSAGES` RBAC read-only gating, invite-code/URL joining (`ServersTab.tsx`), on-demand channel/member/permission hydration with highest role badges and presence sorting (`ServerDrawer.tsx`), and strictly in-memory global search (`GlobalSearchModal.tsx`, `localSearch.ts`).
- **Messages:** Added message replies (with quote previews and reply bar), long-press message action sheet (Reply, React, Pin/Unpin, Edit, Delete with step-up refusal mapping, and Block user), pinned messages modal, DM typing indicators, a curated Unicode emoji picker, and proxied KLIPY GIF trending/search picker (`gifEnvelope.ts`).
- **Messages:** Added safe pure-RN Markdown, `@mention`, and HTTPS-only link rendering, grouped message layout with theme tokens and `(edited)` indicators, cursor-based older-page DM pagination (preserving read-receipt suppression), in-memory per-conversation drafts, RBAC-gated `ServerDrawer` channel selection with inline unavailable reasons, and live `Alerts` tab states (pending friend requests with Accept/Decline, error retry, and empty state only after successful empty loads).
- **Messages** — On compatible servers, browse long conversation lists and see who reacted to a message. Tap an existing emoji to add or remove your reaction.
- **Messages:** Added end-to-end encrypted 1:1 DM creation, Notes to Self, group DM creation and administration (rename, add or remove members, roles, leave, and delete), friends management (Online, All, Pending requests, and Add Friend), live decrypted conversation previews, and real-time WebSocket updates.
- **Security:** Added Account-Key Authority v1 pure-TS Hermes-safe verifier (`src/authority/`) verified against all 573 pinned Desktop parity vectors, backed by native P-384/RSA-PSS primitives and AES-256-GCM (with AAD) monotonic head storage (iOS alternating A/B encrypted files paired with Keychain commit headers; Android `AtomicFile` with `.bak` recovery and Keystore sealing key), plus an exposed `RecipientKeyGate` hook on `e2eeService` (ready for control-plane status endpoint wiring).
- **Security:** Added platform-aware Android Google Play Integrity attestation reflection bridge (`ConcordAttestModule.kt`) with graceful degradation when unconfigured, alongside iOS App Attest.
- **Security:** Added App Lock and Privacy & Safety settings (`AppLockController`, `AppLockOverlay`, `PrivacySafetyScreen`): optional biometric/password unlock, inactivity auto-lock timers, `releaseAll()` key eviction while locked, Android `FLAG_SECURE` and iOS `SceneDelegate` app-switcher privacy shield, and safety number / verified devices display.
- **Security:** Added pure-TS E2EE orchestration (`e2eeService`, encrypted user blob transport for all 5 domains, streaming chunked upload session coordinator with `assertKeyCurrent()` fencing, Recovery Key ceremony, and Trusted Device Recovery v2 requester/responder).
- **Security:** Added hardware-backed P-256 session binding (`DPoP` ES256) on sign-in, MFA verification, and token refresh (ADR-0050), running on a dedicated session queue so refreshes never stall behind biometrics.
- **Security:** Added native Swift and Kotlin E2EE parity primitives (ADR-0051 v1 dormant readers and credential proofs, streaming v2/v3 chunked attachment encryption and upload staging, legacy PBKDF2 unlock, domain-separated preferences keys with v2 biometric bundling, Recovery Key wrap/unwrap, and Trusted Device Recovery v2 P-384 ECDH) behind purpose-separated opaque handle kinds (7 added in #196, expanded to 9 with `authorityRoot` and `authorityDkx` in #197).
- **Messages:** Android now encrypts natively, the same way iOS does. Private keys stay in Android Keystore behind your fingerprint, and phones without secure hardware ask for your password instead.
- **Messages:** Photos and animated images in direct messages now show inline, decrypted on your phone. Other files download only when you ask. On iPhone a tap opens them in a preview inside the app. On Android a hold shares or saves them, because there is no preview yet. Animated images follow your GIF setting, and wait for a tap while your phone asks for reduced motion. A photo with too many pixels to draw shows as a file card instead.
- **Messages:** Text and Markdown files up to 1 MiB load once on screen into a short preview under the file, which you can expand with a tap. Markdown shows as written.
- **Messages:** Videos in direct messages play inline. Videos up to 64 MiB load once on screen and wait for you to press play. Larger ones, up to 256 MiB, wait for a tap to play. A video that fails to download says why and tries again on a tap, and one your phone can't play says so and names its format.
- **Messages:** Hold any attachment up to 256 MiB for half a second to share or save it. For a video, hold its name above the player. On iPhone this opens the share sheet. On Android it offers "Share…" and "Save to phone…". A tap never opens the share sheet, except for unplayable videos and iOS `.webm` videos, which offer a tap-to-open/share fallback.
- **Appearance:** Added the four dark themes (`Concord`, `Leviathan`, `Fox Den`, `Hacker`), bundled display and body fonts (`Droidiga` and `Source Sans Pro`), and a message density toggle in the `You` tab.
- **Navigation:** Added the bottom tab shell (`Messages`, `Servers`, `Alerts`, `You`), collapsible server folders, a partial server drawer on the Home shell (`Channels` and `Members` tabs), connection status banner, loading skeletons, and empty states.
- **Auth:** Added Welcome, account registration with native on-device key generation and email verification, password reset / account recovery flows (supporting both recovery key and 6-digit code formats plus recovery MFA), and capability-gated SSO and Passkey interfaces.

### Changed

- **App:** The app now runs on React Native 0.89.
- **Legal:** The app is now licensed under the Concord Voice Source License 1.1, effective November 30, 2026, and the add-on permission ships beside `LICENSE`.

### Fixed

- **Account recovery:** Mobile checks the server response before it reports a saved or existing recovery key. If it cannot confirm the save, you can retry with the same key until you leave the screen or the app locks. If the app locks first, it tells you whether to keep or discard your copy.
- **Registration:** When a server requires two-step verification for new accounts, the app now says so before you register. If you log in before you set it up, the app tells you to set up an authenticator app in the desktop app. After you set it up, the app tells you to log in again. Both messages replace "This server does not accept this app yet."
- **Servers:** Text, GIFs and attachments you send in a server channel now appear right away instead of only after you reopen the channel. Attachments in server channels now show inline, as they do in DMs.
- **Servers:** An open server channel loads again after you unlock the app, so messages that arrived while it was locked are readable.
- **Messages:** Photos and animated images sent from the app are now labeled as such, so they show inline for everyone instead of as a plain file card.
- **Messages:** On iPhone, live connections now work with servers that accept only TLS 1.3, including Concord's own. The app no longer stays on "Reconnecting…", direct messages open, and tapping Retry on the banner now starts a new connection.
- **Sign-in:** Replaced the placeholder CSS emblem with the real Concord Voice wordmark and crescent-sparkle PNGs rasterized from `assets/brand/*.svg`, and mirrored Desktop's **Choose how you connect** start screen (`Sign In to Existing Account`, `Create New Account`, `Connect to Self-Hosted Server`) so CVNet flows omit the server field and self-hosted IP/domain entry lives on its own screen.
- **Registration:** The app now asks for a one-time invite code when a self-hosted server requires one to create an account, and going back from email verification frees the code. A missing or refused code has its own message instead of "This server does not accept this app yet".
- **Registration** now checks the server’s password requirements and sends your age, Terms of Service and Privacy Policy choices separately.
- **Messages:** A rejected direct message now reports when the server has reached its message storage limit and keeps your draft.
- **Sign-in:** An encryption problem on the device no longer shows up as "Could not reach the server", and the unlock button names your phone's biometric feature.
- **Messages:** Android no longer says "This version of the app is no longer supported". The app now tells the server it is the Android app and which version it is.
- **Sign-in:** When fingerprint unlock can't be turned on, for example because no fingerprint is set up, the app now says why instead of silently signing you out next launch.
- **Layout:** On Android, the tabs and the message box no longer sit under the navigation bar. Screens now pad for the phone's real status and navigation bars.
- **Messages:** GIF messages and messages with attachments no longer show as empty bubbles. GIFs play through Concord's GIF proxy once their message is on screen. As on desktop, they wait for a tap when "Load GIFs automatically" is off in your privacy settings. Each attachment is named with its size, such as "Photo, 2.0 KB".
- **Messages:** On iPhone, saving a photo or video to Photos from the share sheet no longer closes the app.
- **Messages:** A photo or file you send in a direct message now appears in the chat right away, instead of as an empty bubble until you reopen it.
- **Messages:** When the server refuses a message delete, the app now names the step it asks for: set up an authenticator app or security key, or confirm your password.

### Security

- **Auth:** Your password no longer leaves your phone. The app derives two separate secrets from it: one signs you in, and the other unlocks your messages and is never sent. Your account is updated at your next sign-in with a password. After that, app versions from before this one cannot sign in to it, so update Concord Voice on every device.
- **Auth:** The app remembers the identity of each server, and asks you to confirm before it signs in when a server answers with a different one, or when a known server answers at a new address.
- **Auth:** Resetting your password now needs at least 12 characters and three of these: uppercase letters, lowercase letters, numbers and special characters, as sign-up does.
- **Auth:** When a server needs a newer app, sign-in, sign-up and account recovery now ask you to update before you continue.
- **Dependencies:** Moved the build tools to a patched minimatch (GHSA-p9q2-3w37-w9wr). The package is not part of the app.
- **Dependencies:** Patched local copies of picomatch 2.3.2 and 4.0.7, used by Jest, Metro and React Native's build tools, now contain the upstream fix for CVE-2026-138148. No npm release has the fix yet.
- **Dependencies:** SonarCloud now checks the app's npm and Ruby dependencies on `main` for known vulnerabilities. Android Gradle dependencies are only partly covered. CocoaPods has no scanner support, but the iOS pods come from React Native npm packages that are scanned, plus the app's own ConcordCrypto module.

## [0.1.0] - 2026-11-05

The first iOS build signs you in, keeps your session behind Face ID, and reads
and sends end-to-end encrypted direct messages. Android builds run, but
encryption on Android is not built yet.

**6 Total Changes** | 6 Added

### Added

- **Sign-in:** Sign in with your email and password, and confirm with an MFA code when your account requires one.
- **Sign-in:** The app keeps your session across launches and unlocks it with Face ID.
- **Messages:** Read and send end-to-end encrypted direct messages. On iOS, encryption runs natively and private keys stay in the Keychain.
- **Security:** The iOS app proves to the server that it is genuine with Apple App Attest.
- **Messages:** Conversations follow the server's WebSocket event budgets.
- **Updates:** The app sends its version and platform, so a server can require a minimum app version.
