# Confirm recovery key storage before reporting success

[Issue #216](https://github.com/Concord-Voice/Mobile/issues/216)

A refusal alone cannot confirm an existing key. Use the same first-store contract as Desktop. A confirmed store and a specific request for extra proof have separate outcomes. Other failures leave storage unconfirmed.

Keep the exact pending upload only while this screen belongs to the same signed-in account and key context. Permit a retry after a lost response. Discard pending work on cancel, navigation or a context change. Ignore late results and avoid overlapping requests. Never log recovery material. Leave account reset, rotation and the server contract unchanged.

## Acceptance

- Test confirmed, ambiguous and interrupted requests, duplicate taps and account changes.
- Verify compatibility with Desktop and both server versions, then run Mobile checks and inspect the screen.
- Cover at least 80% of new code. Resolve any new blockers, critical defects or high-confidence security findings.
