# Preserve history on legacy Mobile sign-in

[Mobile #215](https://github.com/Concord-Voice/Mobile/issues/215) concerns the upgrade action in You → Encryption Keys. It rewraps the same identity and submits it to the identity replacement endpoint. Self-Hosted v0.6.0 and current server source require an explicit data-loss acknowledgment for that route. Mobile omits it, so the request fails before any keys change. Adding it would authorize a reset that removes saved channel and DM key copies.

## Decision

Remove the upgrade form, its session action and the Mobile request writer. Retain a read-only explanation when the signed-in account uses PBKDF2. Keep password unlock, the per-account Argon2id floor and the restriction on persisting a legacy identity. Leave deliberate reset and recovery flows intact.

A warning beside an enabled action would still permit replacement. No supported service capability currently guarantees a preserving migration. A future upgrade needs an explicit contract and proof from a second installation that the original identity and existing channel and DM history survive. Never probe for support by attempting replacement.

## Acceptance criteria

- A legacy account can unlock with a password and read the explanation. No upgrade button, password prompt or replacement request comes from settings.
- A modern account sees no legacy notice. An observed Argon2id identity retains its downgrade protection.
- Deliberate recovery and reset retain their existing verification and confirmation steps. The Desktop reset contract and server routes stay unchanged.
- Tests use inert accounts and fixtures. No key material appears in logs or persistent test artifacts.
