import type { AuthText } from '../../ConcordCrypto';

/** Any well-formed sign-in, for tests that only need `ConcordApi` to have a session. */
export const signInFields = (email = 'me@example.test') => ({
  email,
  auth: 'A'.repeat(43),
  legacy_proof: 'cHJvb2Y=',
  nonce: 'bm9uY2U=',
});

export const authText = (character = 'A') => character.repeat(43) as AuthText;

export const keyFields = {
  wrapped_private_key: 'V1JBUA==', // pragma: allowlist secret
  key_derivation_salt: 'U0FMVA==',
  key_derivation_alg: 'split-auth-wrap-v1' as const,
  credential_descriptor: '["descriptor"]',
};
