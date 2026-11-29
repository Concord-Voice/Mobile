# Message capacity refusal

Preserve capacity as a typed DM send error. Correlate an enriched error to one send waiter and keep other acknowledgements active. Code-only legacy errors use capacity wording through the existing draft-restoration flow.

## Acceptance

Add a regression for the changed message contract, observe it fail, then implement the narrow handler change. Verify the existing related tests, a correlated refusal alongside a successful send where applicable, and the legacy response. Record the exact-head tests and review in the PR.
