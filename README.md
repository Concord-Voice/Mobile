# Concord Voice Mobile

<a href="https://sonarcloud.io/summary/new_code?id=Concord-Voice_Mobile"><img align="right" src="https://sonarcloud.io/api/project_badges/quality_gate?project=Concord-Voice_Mobile" alt="Quality gate" /></a>

[![Lines of Code](https://sonarcloud.io/api/project_badges/measure?project=Concord-Voice_Mobile&metric=ncloc)](https://sonarcloud.io/summary/new_code?id=Concord-Voice_Mobile)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=Concord-Voice_Mobile&metric=coverage)](https://sonarcloud.io/summary/new_code?id=Concord-Voice_Mobile)
[![Security Rating](https://sonarcloud.io/api/project_badges/measure?project=Concord-Voice_Mobile&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=Concord-Voice_Mobile)
[![Reliability Rating](https://sonarcloud.io/api/project_badges/measure?project=Concord-Voice_Mobile&metric=reliability_rating)](https://sonarcloud.io/summary/new_code?id=Concord-Voice_Mobile)
[![Maintainability Rating](https://sonarcloud.io/api/project_badges/measure?project=Concord-Voice_Mobile&metric=sqale_rating)](https://sonarcloud.io/summary/new_code?id=Concord-Voice_Mobile)

[![AI Code Assurance](https://sonarcloud.io/api/project_badges/ai_code_assurance?project=Concord-Voice_Mobile)](https://sonarcloud.io/summary/new_code?id=Concord-Voice_Mobile)
[![Dependabot](https://img.shields.io/badge/Dependabot-enabled-success?logo=dependabot)](./.github/dependabot.yml)
[![license](https://img.shields.io/badge/license-CVSL%201.1-blue)](./LICENSE)
[![security](https://img.shields.io/badge/security-policy-green)](https://github.com/Concord-Voice/.github/blob/main/SECURITY.md)
[![status](https://img.shields.io/badge/status-pre--alpha-orange)](#not-built-yet)
[![platforms](https://img.shields.io/badge/platforms-iOS%20%7C%20Android-blue)](#run)

[![SonarQube Cloud](https://sonarcloud.io/images/project_badges/sonarcloud-dark.svg)](https://sonarcloud.io/summary/new_code?id=Concord-Voice_Mobile)

The Concord Voice mobile app for iOS and Android.

**Website:** [concordvoice.com](https://concordvoice.com) | **Wiki:** [Mobile wiki](https://github.com/Concord-Voice/Mobile/wiki) | **Security:** security@concordvoice.com

[![sponsor](https://img.shields.io/badge/sponsor-Concord--Voice-pink?logo=github-sponsors)](https://github.com/sponsors/Concord-Voice)

---

## Introduction

Concord Voice is a privacy-first place to talk with your friends, your community, or your team. It gives you voice calls, video, screen sharing, and chat. Your device encrypts each message before it leaves, so our servers store your messages only as scrambled data that we cannot read. You can use our hosted service, or you can run the same software on your own hardware.

This repository holds the mobile app. It is in early development, so it is not in the App Store or Google Play yet.

The app keeps the same promise as the desktop app: your phone encrypts your messages, and the server never sees them in plain text.
Both platforms run the encryption code natively. iOS keeps the saved identity in the Keychain. On Android, a hardware-backed Keystore key protects the saved identity file.

For the design and source map, see the [mobile architecture](docs/architecture.md). For usage and build guides, see the [Mobile wiki](https://github.com/Concord-Voice/Mobile/wiki).

---

## Technical overview

The React Native client for iOS (#206) and Android (#205). The app lives at the root of this repository.

### Layout

- `App.tsx`: the app shell: sign-in, registration, recovery, MFA, and Home (`Messages`; `Servers` with invite join, collapsible folders, `ServerDrawer` with member roles/presence, and live E2EE `ChannelChatScreen`; `Alerts`; `You`; and in-memory `GlobalSearchModal`). Screens follow the internal design prototype's dark themes.
- `native/ConcordCrypto/`: the native message-crypto module for both platforms. Its iOS pod uses CryptoKit
  AES-256-GCM, Security.framework RSA-OAEP-4096, vendored reference Argon2id, and a
  biometry-bound Keychain. Keys stay native, and JS holds only opaque handles. JS can
  still ask for a channel key to be wrapped to any public key it passes, so the JS
  bundle is inside the trust boundary. It also downloads and decrypts attachments
  (desktop's chunked v2/v3 envelopes and legacy single-shot blobs), file to file, one
  8 MiB chunk in memory at a time, and exposes native `pickAttachment` (`PHPickerViewController` /
  `UIDocumentPickerViewController` on iOS; `ACTION_OPEN_DOCUMENT` on Android) for chunked v3
  uploads plus `copyToClipboard` (`localOnly` + 60s expiry on iOS; `EXTRA_IS_SENSITIVE` on
  Android 13+). `Tests/attachment-vectors.json` holds desktop's own
  outcomes for those formats (`scripts/generate-attachment-vectors.mjs`), and the iOS and
  Android tests both check against it.
- `src/ConcordCrypto.ts`: the typed JS bridge to that module.
- `native/ConcordCrypto/Sources/ConcordAttest*.swift`, `native/ConcordCrypto/android/.../ConcordAttestModule.kt`, and `src/ConcordAttest.ts`:
  Platform-aware client attestation for the control plane: Apple App Attest on iOS
  (Secure Enclave key, `appattest-environment` entitlement) and a Google Play
  Integrity reflection bridge on Android (gracefully reporting unavailable when
  the SDK or cloud project number is not configured).
  `ConcordApi` attests only when the server refuses a request with
  `ATTESTATION_MISSING`, `EXPIRED` or `INVALID`, and retries once.
- `src/authority/`: pure-TS Hermes-safe port of Desktop's Account-Key Authority v1
  verifier with an injectable `AuthorityCryptoBackend` (native Swift/Kotlin in
  production; WebCrypto in Jest). All 573 pinned vectors in
  `docs/design/account-key-authority-vectors.json` are verified by
  `src/__tests__/authorityVectorsParity.test.ts`. Native authority head stores
  enforce monotonic rollback protection and AES-256-GCM (with AAD) integrity
  (5 XCTest methods in `ConcordAuthorityTests.swift` and 5 JUnit tests in
  `ConcordAuthorityTest.kt`).
- App Lock & Privacy (`src/security/appLockController.ts`, `src/stores/securityStore.ts`,
  `src/ui/AppLockOverlay.tsx`, `src/ui/PrivacySafetyScreen.tsx`): optional
  biometric/password app lock with inactivity auto-lock timers, native
  `releaseAll()` key eviction while locked, Android `FLAG_SECURE` and iOS
  `SceneDelegate` app-switcher privacy shield, attestation status, and safety
  number / verified device summary under **You › Privacy & Safety**.
- `src/core/`: the control-plane REST client (sign-in with code-based MFA, token
  refresh with one shared rotation and a single retry on 401, logout), the DM WebSocket,
  and `createSocket`, which opens every socket with the app's fixed origin
  `app://concord-mobile`. Servers must list that origin in `ALLOWED_ORIGINS`.
  On iOS it uses the native `URLSessionWebSocketTask` transport in
  `native/ConcordCrypto/Sources/ConcordWebSocket.swift`, which supports TLS 1.3;
  Android uses React Native's WebSocket.
  Every request and the socket URL also carry the app's version (the bundle's marketing
  version as major.minor.patch) and platform (`X-Concord-Client-Version`,
  `X-Concord-Client-Platform`; `client_version`, `client_platform` on the socket), for the
  server's minimum-version check. A refusal (`CLIENT_VERSION_TOO_OLD`) asks the user to
  update. A failed version lookup is retried on the next request.
- Recovery Key (`src/ui/EncryptionKeysScreen.tsx`, `src/e2ee/recoveryKeyCeremony.ts`):
  keep your original key if the server confirms that one already exists. If
  Mobile cannot confirm a save, retry with the same key before you leave the
  screen. You can cancel before sending or after an unconfirmed result.
  Canceling, signing out or an app lock clears the pending key from the screen.
  The card keeps the result of your last save, or a warning that a sent key may be
  saved, until the app restarts.
- DM conversations (`src/state/conversation.ts`, `src/ui/Chat.tsx`): opening a
  conversation subscribes to the DM socket before requesting the newest page. It fetches
  and unwraps each key epoch it uses (`GET /e2ee/keys/:id?version=N`) and decrypts each
  message natively. Sending encrypts under the current epoch and moves to a newer one once
  a peer's message under it decrypts. The server is authoritative on epochs: a key
  served for another epoch than asked is refused, a refused epoch is not fetched again
  for 30 seconds, and a live label more than one past any epoch seen is not fetched at
  all. Unlabelled rows open with the current key, and rows labelled 1 fall back to it,
  as on desktop. A message that will not decrypt, or whose key cannot be loaded, is
  shown as such, never dropped, and sends no read receipt. Live messages that arrive
  while history loads merge into it in order. A dropped socket is shown; reopening the
  conversation reconnects. A server overload close (1013) pauses manual reopening across
  conversations for the server's validated 100–30000 ms delay (1000 ms if its reason is
  invalid). The pause survives token refresh within that sign-in; expiry never opens a
  socket automatically. Valid budget advisories fail pending operations with a local
  busy message; malformed advisories are ignored, and operations are never replayed
  automatically. GIF messages load through the server's GIF proxy once they are on
  screen, with an access token rotated ahead of expiry, and wait for a tap when the
  user's "load GIFs automatically" privacy setting is off. On iOS the URL cache is
  memory only, so those credentialed requests never reach Cache.db. Attachments follow
  the shared display policy. Photos and animated images show inline once on screen, up
  to 64 MiB (a larger photo waits for a tap). Animated ones also wait for a tap when
  GIFs load on tap or the phone asks for reduced motion. A photo over 24 megapixels
  shows as a file card instead, because Android cannot draw it. A failed photo says why
  and tries again on a tap. Other files show their kind and size and download only when
  asked, up to 256 MiB. On iOS a tap downloads the file and shows it in the system
  previewer (QuickLook) inside the app, and says so when it can't; on Android a tap does
  nothing, and the card says "No preview on Android yet. Hold to share or save".
  `text/plain` and `text/markdown` files up to 1 MiB preload into a nine-line preview
  under their label, which expands it, to at most 64 KB; one that cannot be read shows
  only a file card. Both show as plain text, never rendered as Markdown. Videos play
  inline through `react-native-video`, paused until played: up to 64 MiB they preload
  once on screen, and a larger one, up to 256 MiB, asks first ("Large video, {size}. Tap
  to play"). A failed download says why and tries again on a tap; a video the phone
  cannot play (or a `.webm` video on iOS) names its format and offers tap-to-open/share.
  The player has no AirPlay, buffers only seconds on Android, and keeps its file from
  cache eviction while on screen. Android leaves out media3's streaming formats, because
  the app plays only local files; media3 adds the auto-granted `ACCESS_NETWORK_STATE`
  permission. A long press of half a second on any attachment up to 256 MiB except a GIF
  message (on a loaded video, on its name above the player), or the screen-reader action
  "Share or save", is the main way a file leaves the app, besides the iOS previewer's own
  share button and the tap-to-open/share fallback on unplayable or iOS `.webm` videos. On iOS it downloads the
  file if needed, then opens the share sheet, typed by the file's extension. On Android
  it first offers "Share…" and "Save to phone…" (the system save picker, which needs no
  storage permission), then downloads; dismissing the menu downloads nothing. One hold
  runs at a time. The iOS preview and the Android save accept only files in the app's
  attachment folder, through the same check as text reads and deletes, and the save
  writes only to a document the system picker returns. Sign-out closes an open
  previewer. `NSPhotoLibraryAddUsageDescription` lets the iOS share sheet save to
  Photos. The ciphertext downloads natively (https only, no redirects, capped in bytes
  and at 30 minutes) and never enters JavaScript. Attachments decrypt with the key epoch
  the server names in `X-File-Key-Version`, else the current one. Plaintext lands in the
  app's cache folder, which is emptied at sign-out (cancelling a running download), at
  session expiry and at every launch; a failed decrypt leaves none behind. The app keeps
  up to 256 MiB of opened files, counted from the decrypted files rather than the
  server's sizes, and deletes the oldest past that, except files that a video on screen,
  or a running share or save, holds. A file is reused only in the chat that opened it.
  On compatible servers, the Messages tab follows conversation pages in server
  order. Open a conversation to read a deferred preview. Tap an existing reaction
  to add or remove yours. Choose **View reactions**, then an emoji to see who
  reacted without changing your own reaction. Older servers keep the previous DM
  experience. Replies, edit/delete/pin message actions, pinned messages, typing
  indicators, a general emoji picker, a proxied KLIPY GIF picker, encrypted attachment
  uploads, and sensitive native clipboard copy ("Copy text") are built.
- Persisted sessions (`src/state/session.ts`): after sign-in, the unlocked identity key
  is stored behind Face ID / Touch ID, and the session record (server, machine id,
  refresh token, session id, user id) in a device-only Keychain item readable after
  first unlock. The record is rewritten in place, best effort, on every token rotation. On
  launch, Face ID reopens the key and the refresh token rotates back into the same
  server session. Any unlock failure other than a missing key keeps everything for an
  "Unlock with Face ID" retry; a lockout or Keychain fault (unlike a cancel) also says
  so, and the password still signs in. A changed Face ID set, a refused
  refresh or a sign-out ends the session (server revocation is best effort) and deletes
  both items; a changed Face ID set that cannot reach the server keeps the record so
  the next launch retries the revocation, and a sign-out whose delete fails is retried
  once and then reported. Devices with no biometrics enrolled save nothing and sign in
  on every launch. The machine id is a native random UUID.

The crypto and core code come from the #663 framework probe.

### Run

```sh
npm ci
npm test && npm run typecheck && npm run lint
npm start                                           # Metro
cd ios && bundle install && bundle exec pod install && cd ..
npm run ios                                         # or: npm run android
```

`bundle install` needs Ruby 3.2 or newer, so install one with Homebrew or rbenv first; macOS's system Ruby 2.6 is too old.

React Native 0.89's included Gradle build selects Kotlin 2.3.21, which can read
Gradle 9.9.4's embedded Kotlin 2.4 metadata, so the earlier Kotlin patch is gone.
The app uses the same Kotlin version. Keep Gradle at 9.9.4 or later with its
official distribution checksum: the template's older Gradle would restore vulnerabilities
[GHSA-j5m7-59rp-24f5](https://github.com/gradle/gradle/security/advisories/GHSA-j5m7-59rp-24f5),
[GHSA-xwqc-3h47-hg64](https://github.com/gradle/gradle/security/advisories/GHSA-xwqc-3h47-hg64)
and [GHSA-mvvg-497x-hmj8](https://github.com/gradle/gradle/security/advisories/GHSA-mvvg-497x-hmj8).
Before you raise Gradle, check that React Native's Kotlin can read the metadata
in the new version. `android-toolchain.test.mjs` compares the two.

The repository refuses keystore files, so Android debug builds need a local one:

```sh
keytool -genkeypair -keystore android/app/debug.keystore -storepass android \
  -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 \
  -validity 10000 -dname "CN=Android Debug,O=Android,C=US"
```

The iOS deployment target is 16.0. iOS 16 is best-effort and untested. Historical
framework probes covered iOS 17.5 and later simulators; each dependency candidate
has runtime evidence only for the exact OS recorded in its own artifact. Android
minSdk is 26; the automated runtime guest is API 36, and other API levels are not
covered by that run.

Release builds are unsigned on purpose until a release key exists. The password
never leaves the phone: the app derives one value that signs in and another that
opens the account key ([design](docs/superpowers/specs/2026-12-30-split-credential-mobile-design.md)).
An account from before this change moves to it at its next sign-in with a password.

### Native validation

Use Node 22.13 or later in the 22.x line, Node 24.3 or later in the 24.x
line, or Node 26 or later, as required by React Native 0.89.

After a React Native upgrade, run `bundle exec pod install` on macOS and commit
the generated `ios/Podfile.lock` before merging. Validate iOS and Android builds
and the native crypto tests with the resolved native dependencies; the JavaScript
tests mock the native bridge.

The `Mobile native validation` workflow runs on pull requests that change the app,
its native projects or dependencies, its own workflow, the IOC gate workflow or
`scripts/security/**`, and on manual dispatches. It is advisory, not merge-required. After the IOC scan, its hosted macOS job resolves a fresh candidate
lock with `bundle exec pod install` and uploads `mobile-pod-lock-<run>-<attempt>`.
The artifact contains `Podfile.lock`, a native-project patch and source/digest
provenance for review. Download it from that run, review the changes and commit
the generated lock and any required project changes to the PR.

The job then restores the committed lock, requires `pod install --deployment`
without tracked toolchain/project changes, and builds the iOS simulator app in
Release configuration. An outdated committed lock still fails this gate even
when the candidate artifact uploaded successfully. The hosted Android job builds
the existing unsigned Release target for arm64-v8a and armeabi-v7a.

After those normal builds, the workflow runs a separate test-only `ENTRY_FILE`
variant (`scripts/native-runtime-probe/index.tsx`) on fresh owned devices. It
requires a positive native layout event, native RN/React versions, a Release
Hermes runtime whose OSS release version equals the selected native Pod/Maven
engine version, matching HBC header version, and one fresh nonce- and
app-PID-bound result. The compiler's self-reported release (the Linux `hermesc`
prints 1.0.0), compiler-package metadata and actual bundled native-library digest
are recorded separately.
An armed probe, silence or a successful build does not pass the runtime gate.

On the exact installed iOS runtime recorded in the report, it calls the production
`src/ConcordCrypto.ts` adapter: create/unlock identity, wrap/unwrap a channel key,
encrypt/decrypt, and refuse authenticated tampering, wrong password, wrong key
kind and a released handle. All native handles are released. The existing
`ConcordCrypto-Unit-Tests` CocoaPods scheme must also report all 14 self-contained
tests passed and the two optional reciprocal-vector tests explicitly skipped. The native
runner also checks the committed nonmedia vector corpus on both platforms. These checks
exercise the crypto implementations. They do not exercise physical-device biometrics or the chat UI.

Android uses a checked API 36 Google APIs x86_64 revision 7 image. Compile SDK 37
and target SDK 36 are set in `android/build.gradle`; the guest is not Android 37 runtime evidence.
Hardware mode requires read/write access to `/dev/kvm`. The hosted runner exposes
the device without granting the runner user access, so the workflow adds a udev
rule on that disposable runner before the probe. The probe itself never changes
host permissions. Software emulation is a bounded fallback when KVM is absent:
the installed emulator must identify as version 37.3.10.0/build 16970787, match its
package properties and positively advertise `off` in that exact binary's
`-help-accel`. The runner records the actual package/help/executable hashes and
bounded numeric identity before refusing an unsupported or ambiguous tool. It
chooses explicit `-accel off`, reporting software mode separately. Advertised
support is not proof that this API 36 image boots or performs adequately; the unchanged boot/runtime bounds and
positive runtime cases still decide, with no restart or timeout relaxation.
The APK install alone is retried, at most twice and only after an adb transport
drop or a package manager exception on the fresh guest. The emulator is never
restarted, and any `INSTALL_*` refusal fails at once.
The disposable guest gets 4 GB of RAM and has install-time package verification
turned off; nothing else about the guest is changed.
The Android runtime probe requires the production crypto module. It checks identity unlock,
conversation key wrapping, encrypted messages and failure cases through the same bridge as iOS.
A copy of the runtime APK is signed with an isolated disposable test key, which
supplies no production signing or trusted-install evidence.

The host runners bound `simctl boot` to 2 minutes, the wait for a booted
simulator to 10 minutes, Xcode scheme listing to 5 minutes, emulator boot to 5
minutes, Android runtime observation to 3 minutes, native XCTest to 10 minutes
and each runtime build to 20 minutes. On iOS, a simulator whose bootstatus gives up by itself is shut down and booted once
more, which can slightly more than double the combined boot and wait bound. The
app is terminated and launched again, at most twice, after a failed launch (bounded
to 3 minutes) or no verdict within 90 seconds, so iOS observation is bounded to
about 14 minutes after the install, which has its own 2-minute bound. Any other
failure fails at once. Only the isolated XCTest action enables module testability
for its Release product copy;
ordinary Release application builds keep their existing settings. They stop/delete
only the simulator/emulator, AVD and test key they created. Uploaded artifacts are
limited to version/digest/source metadata, fixed case booleans, sanitized test IDs
and cleanup receipts; raw runtime/XCTest logs and native values are not uploaded.
An XCTest failure retains only a fixed diagnostic category, known test IDs and,
for compiler errors, up to eight owned Swift source locations with numeric line
and column and a fixed reason code. External filenames, raw compiler messages
and full paths are excluded. Failed emulator metadata commands retain only the
fixed command stage and reason, plus an exact known SDK launcher library name or
`UNKNOWN` for loader failures, with runtime still `NOT RUN`. This diagnostic does
not install a library or establish a remedy. The same sanitized
diagnostics and cleanup metadata are printed to the job log for review.
The iOS consumer starts a bounded live INFO log stream before launch and filters
the result by app PID and nonce; it does not rely on historical log persistence.
The probe pins the versions it proves: React Native and the Hermes engine in
`scripts/native-runtime-probe/run.mjs`, and the emulator build in `devices.mjs`.
A PR that bumps React Native must update those pins in the same change, or the
probe refuses with `installed-version-mismatch` or
`native-engine-selection-mismatch` before producing any evidence.
The default application never imports the probe. Reproduce its runner contracts
with `node --test scripts/native-runtime-probe/*.test.mjs`; use the workflow on
hosted macOS/Linux for the actual native executions.

### Local checks

[pre-commit](https://pre-commit.com/) runs the secret scanners (detect-secrets,
gitleaks, TruffleHog), actionlint, Semgrep and the supply-chain guards before
each commit:

```sh
pipx install pre-commit
pre-commit install --hook-type pre-commit --hook-type commit-msg
```

Two hooks need tools that pre-commit does not install:

- **Semgrep** runs under `python3.9`, because its dependencies do not work on
  newer Pythons. On macOS, Command Line Tools ships it at
  `/Library/Developer/CommandLineTools/`.
- **TruffleHog** calls a local `trufflehog` binary (`brew install trufflehog`).

Dependabot proposes weekly updates for npm, Bundler (CocoaPods), Gradle, GitHub
Actions and the CI tool manifests. Exact pins and Dependabot `ignore:` rules are
documented in `.github/dependency-pin-exceptions.json`. PR CI fails when one has
no entry there, so the check does not depend on local pre-commit hooks.

### Not built yet

- Voice, video, push notifications, and server mention alerts (Servers tab, invite join, RBAC-gated `ServerDrawer`, live E2EE text `ChannelChatScreen`, encrypted attachment uploads and inline rendering, sensitive clipboard copy, iOS `.webm` tap-to-open/share fallback, and in-memory `GlobalSearchModal` are built, and `AlertsTab` shows pending friend requests and unread DMs; calling and push notifications remain to be wired).
- WebAuthn (passkey) MFA.
- MFA setup. When a server requires MFA at sign-up, the app warns before registration and sends the person to the desktop app to set it up.
- Store-release CI.

Scanner workflows are shared with the server repositories. The IOC-gated app
checks run `npm ci`, `npm test`, `npm run lint` and `npm run typecheck` on pull
requests. This CI job was accepted on 2026-10-24; before it, Mobile had no
app-level CI.
Before `npm ci`, app checks and both native jobs run
`scripts/security/reject-package-manager-config.sh`, which fails on any tracked
`.npmrc` or `.yarnrc`, `npm-shrinkwrap.json`, `node_modules` path, symlink or
unexpected `package.json`.

IOC-gated CodeQL and Scorecard scans also run on pushes to `main` and daily.

The IOC list itself (`scripts/security/iocs/shai-hulud-2.0.txt`) refreshes
daily through `refresh-ioc-list.yml`. The workflow pins the upstream CSV to a
commit and regenerates the list. If anything changed, it opens a PR authored
by the org App, so that PR's required checks run. That needs the org variable
`PUBLIC_MIRROR_APP_CLIENT_ID` and the secret `PUBLIC_MIRROR_APP_PRIVATE_KEY`
to be visible to this repository; without them the run fails at the token step.
`scripts/security/check-ioc-refresh-pr.sh` guards every refresh PR. The guard
requests auto-merge only for a small, additions-only delta that collides with no
tracked `package-lock.json`. Removals, oversized deltas, collisions and
provenance mismatches stay open for `@Concord-Voice/security` review.

Protected scanner runs read Semgrep rules and exclusions from the immutable
workflow revision, while scanning PR source. PR ignore files and inline Semgrep
suppressions cannot narrow that coverage. Protected OSV scans also include
Git-ignored lockfiles. Scanner-policy changes must land on `main` before the
required workflow is repinned to their merge commit.

Gradle dependency locking covers the shipped Android dependencies only.
`android/app/gradle.lockfile` pins `:app`'s `releaseRuntimeClasspath`, which is
what goes into the release APK, so OSV-Scanner can read it; without a lockfile it
sees no Gradle dependencies at all. The Android Gradle plugin's own build, lint
and test classpaths stay unlocked. After you change an Android dependency, a
`react-native-video` bump included, run
`./gradlew :app:dependencies --configuration releaseRuntimeClasspath --write-locks`
in `android/`. A stale lockfile fails the build.

SonarCloud (project `Concord-Voice_Mobile`) analyses `src/` with Jest coverage.
On pull requests, the protected required build dispatches `sonarcloud.yml` from
`main` in the `protected-sonar` environment. That run verifies the caller's
OIDC proof (`tools/sonar-caller-proof`) and scans an inert copy of the PR
source. `sonar-main.yml` analyses `main` daily. Fork PRs skip the scan.

SonarCloud dependency analysis (SCA) runs only in `sonar-main.yml`. The
protected PR scan sets `sonar.sca.enabled=false`, because SCA can run build
tools and that job holds `SONAR_TOKEN`; PR-time dependency gating stays with
OSV-Scanner and Dependabot. SCA reads npm and Ruby from the committed
`package-lock.json` and `Gemfile.lock`. The main scan imports the committed
Android release runtime lock, the native module's pinned test dependency, and
the CI PyYAML pin as a CycloneDX SBOM without running Gradle or Pip. Gradle
build-script resolution remains off (`sonar.sca.gradleNoResolve=true`) because
it would run build logic in the job holding `SONAR_TOKEN`; unversioned build
plugins are not represented in this SBOM. Dependabot watches both Gradle
directories, but cannot infer a version from an unversioned declaration alone.
CocoaPods (`ios/Podfile`) is not supported by SCA. OSV-Scanner
cannot scan it either: it does not extract `ios/Podfile.lock` by default, and
`osv.dev` has no CocoaPods ecosystem. No pod is versioned on its own. Each one
comes from `react-native` or a React Native module in `package-lock.json`, which
both scanners read, or is the local `ConcordCrypto` pod.

---

## Security

Report a vulnerability by email to security@concordvoice.com. Do not open a public issue for it. The [security policy](https://github.com/Concord-Voice/.github/blob/main/SECURITY.md) describes the disclosure process.

---

## Contributing

We welcome help. Read the [contributing guide](https://github.com/Concord-Voice/.github/blob/main/CONTRIBUTING.md) and the [code of conduct](https://github.com/Concord-Voice/.github/blob/main/CODE_OF_CONDUCT.md) before you open a pull request. Report bugs and request features in our [feedback repository](https://github.com/Concord-Voice/Concord-Voice/issues).

---

## License

This repository uses the Concord Voice Source License 1.1 (CVSL 1.1). Anyone can read the source. Personal and non-profit use is free. Any use by a for-profit company or a government body needs a commercial license. Anyone, including a business or government body, may run the unmodified Concord Voice apps to connect to Concord Voice or to a properly licensed server without one. Each version converts to AGPL-3.0-or-later on 2030-02-15 at the latest.

See [LICENSE](./LICENSE) for the full terms.

---

## Contact

- **Website:** [concordvoice.com](https://concordvoice.com)
- **Security:** security@concordvoice.com
- **Privacy:** privacy@concordvoice.com
- **General:** contact-us@concordvoice.com
