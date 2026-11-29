# Message capacity refusal

Preserve capacity as a typed DM send error. Correlate an enriched error to one send waiter and keep other acknowledgements active. Code-only legacy errors use capacity wording through the existing draft-restoration flow.

An enriched capacity response must provide a nonce of 1–128 UTF-8 bytes. Ignore an invalid correlation and leave the waiter available for the expected acknowledgement.

## Acceptance

Add a regression for the changed message contract, observe it fail, then implement the narrow handler change. Verify the existing related tests, a correlated refusal alongside a successful send where applicable, and the legacy response. Record the exact-head tests and review in the PR. Exercise a non-ASCII nonce whose UTF-8 encoding exceeds the limit and confirm the following matching acknowledgement resolves.
