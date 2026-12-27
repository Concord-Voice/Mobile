# Implementation plan for #219

1. Test authors cover byte and category boundaries, malformed input, form state, metadata, rejection and outgoing JSON.
2. Mobile implements shared registration checks and the selected-service form, then passes explicit choices through the session and API. Preserve key cleanup and sign-in.
3. Documentation explains the policy links, consent and password requirements. Stage the guide for the same release.
4. Run type checks, lint and Jest. Exercise disposable accounts against isolated services on iOS and Android and record any verification limits.
