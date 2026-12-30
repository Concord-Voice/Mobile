# Split login credential: Mobile design

The wire format is ADR-0051 in the Self-Hosted repository. This document says how the iOS and Android app uses it. Where the two differ, the ADR wins. The Desktop design in the Desktop repository explains the shared decisions in more detail.

## 1. Goal

The password never leaves the phone. Native code derives three independent values from it: `auth` goes to the server, `wrap` protects the account key, and `prefs` protects the synced settings. JavaScript sees only `auth`. `wrap` and `prefs` stay behind native handles.

- **No downgrade.** No server answer, missing route or stored record makes this app send a password. A server without the settings route is "too old", and the app says so.
- **The server's identity comes first.** The app checks the credential realm before it derives anything from the password.

## 2. Modules

| Module                         | Job                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `src/e2ee/splitCredential.ts`  | settings request, descriptor checks, new keys under a new credential, the fields of a recovery reset   |
| `src/e2ee/splitSignIn.ts`      | one sign-in attempt, the upgrade of a legacy account, the second sign-in                               |
| `src/e2ee/accountMemory.ts`    | the realm of each server address, which accounts are split, the public key of each account             |
| `src/state/session.ts`         | order of the steps, MFA, cancellation, release of handles                                              |
| `ConcordKeyStore.swift`, `.kt` | derivation, proofs, wraps, and moving a document to another preferences key without reading it as text |

`auth` has the branded type `AuthText`, which only `src/ConcordCrypto.ts` creates. `src/__tests__/authTextSource.test.ts` fails when another file creates it, or when a password field of a request holds something else.

## 3. Sign-in

1. `POST /auth/credential-settings` with the typed name, trimmed once. The sign-in request and the proof use the same text. The app accepts only the fixed Argon2id costs.
2. Claim the realm for this address. The app asks the user when the address had another realm, when the realm is known from another address, or when a server that the app has a saved session or a remembered key for has no realm yet. The default answer stops the sign-in. When the saved session cannot be read, the app treats it as a saved server without a realm.
3. Derive the split values and the legacy proof. Both runs always happen, so the time to the request does not show what the app knows.
4. `POST /auth/login` with `auth`, `legacy_proof` and `nonce`. For an account that this device knows as split, `legacy_proof` is 32 random bytes.
5. The answer is a session, an MFA challenge or an upgrade offer. A session must name `split-auth-wrap-v1` and the salt of the descriptor from step 1. Then the app opens the account key, and only then stores the split mark and the public key.

A request that is no longer the one the user waits for stops at the next check, and its handles are released.

## 4. Upgrade

1. Check the offer: realm, generation 1, `argon2id` or `pbkdf2`, and a wrap salt that differs from the legacy login salt.
2. Open the old key. Its public key must equal the one in the offer and every one this device remembers for the typed name and the account id. When the device knows neither name, but does know keys of other accounts on this server, or at an address whose server it does not know yet, and the key is not one of them, the app asks whether this is a different account. The default answer stops the upgrade.
3. Make a new descriptor, wrap the same key, open that wrap again and compare the public key.
4. Move each of the five synced documents byte for byte. One that does not open, or that was never a ciphertext, keeps its old data on the server.
5. Open the challenge, compute the proof and submit. After a network failure or a 5xx, send the identical bytes again, at most three times. After an answer that decides nothing, a later refusal says that the result is unknown.
6. Sign in again with the new credential. This sign-in derives nothing: it uses the values from step 3. MFA can ask for a second code, and the screen says why.

## 5. Accounts without a password sign-in here

The app has no provider sign-in yet, so it has no unlock screen that could upgrade such an account. The work that adds one must follow section 6 of the Desktop design.

## 6. Registration and recovery

- Registration sends `auth`, the descriptor and the wrapped key. `pending_auth` confirms the email address.
- A recovery reset takes the realm, the next generation and the account key generation from the recovery answer. With a recovered key, its public key must equal the one of the account. Otherwise the app makes a new key.
- A reset makes no session. The next sign-in stores the split mark, after the key opened.
- The server cannot check the strength of a password it never sees, so the app applies the registration rule to resets too.

`pbkdf2` stays accepted in an offer, because only the upgrade can move such an account. The app derives the old wrap key from it on the phone, and nothing from it goes to the server.

The old in-session change from PBKDF2 to Argon2id is gone, with its card in **Encryption Keys**. It sent the password, and the split upgrade replaces it.

## 7. What the phone remembers

One JSON record: realms by address, split marks by realm, public keys by address. Names are stored as SHA-256 digests. It holds no secret.

| Platform | Place                                                                        |
| -------- | ---------------------------------------------------------------------------- |
| iOS      | its own Keychain item, for this device only, readable after the first unlock |
| Android  | `noBackupFilesDir/concord-accounts.json`, written atomically, not encrypted  |

Android does not encrypt it, because a lost Keystore key would make it unreadable, and the app would then refuse every sign-in. Someone who can write to the app's private storage can also replace the app's other files.

- **Only "nothing stored" counts as empty.** A read error stops the sign-in. A damaged record offers a reset, and "Do not continue" is the default. After a reset, every address without a realm gets the question.
- Sign-out keeps the record.
- A key that opened under a legacy wrap only fills an empty entry. A key that opened under a split credential replaces it.
- A restored session stores its public key under the account id as soon as the biometric check opens the key, before the first request. So a server that refuses the session, or lies about the account's names, cannot keep the app from knowing the key. The names and the realm follow when the server answers. Nothing is derived for that, and a failure keeps the session.
- **Forget my accounts on this server**, on the sign-in form, removes the keys of that address, and the split marks unless the phone still knows an account at another address of the same server. The realm stays. The user must confirm it, and the app never offers it after a failed sign-in. The ADR requires this way back for a server that was restored from an old backup.
- The third realm question of the ADR compares an authority trust chain. This app does not use one yet.

## 8. Limits

- A hostile server that holds the legacy login hash can offer its own key during an upgrade. The remembered public key stops that. A phone that never opened the account's key cannot notice it. The ADR lists this limit. That includes a phone whose user updates the app, skips the biometric unlock and types the password: the app cannot read the saved key without the unlock.
- A username can move from a split account to a legacy one. This phone then sends random bytes for the new owner. The message says to sign in with the email address.
- A phishing server can pass a sign-in on to a real server that this phone never used. The realm is then new here, so nothing looks wrong. MFA does not stop a live relay.
- A JavaScript string cannot be wiped. The typed password stays in memory until the garbage collector takes it. The app drops its reference when the sign-in, its MFA step and its upgrade end, and after 15 minutes without a code.

## 9. Self-review

Cycle 1 compared each rule of the ADR with the code. It led to the early record of the saved key, the question for an unknown account, the check of a realm before a question shows it, and the question when the saved session cannot be read. The tests for a hostile server are in `src/__tests__/splitSignIn.test.ts`, under "a restored session".

Cycle 2 found that the realm question at another address still depended on the saved session, which a server can end. An address with a remembered key and no realm now counts too. It also corrected the end of an expired MFA step and some statements in the threat model. The question about a changed identity now names another server that has the same one.
