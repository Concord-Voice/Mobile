import { utf8ByteLength } from '../utils/utf8';

export type RegistrationConsent = {
  ageConfirmed: boolean;
  termsAccepted: boolean;
  privacyAccepted: boolean;
};

export function confirmed(consent: RegistrationConsent): boolean {
  return (
    consent?.ageConfirmed === true &&
    consent.termsAccepted === true &&
    consent.privacyAccepted === true
  );
}

// Match Self-Hosted's ValidatePasswordStrength without altering the password.
export function isRegistrationPasswordValid(password: string): boolean {
  let bytes: number;
  try {
    bytes = utf8ByteLength(password);
  } catch {
    return false; // Incomplete surrogate pair during input.
  }
  if (bytes < 12 || bytes > 128) return false;
  const groups = [
    /[A-Z]/,
    /[a-z]/,
    /\d/,
    /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/,
  ];
  return groups.filter(group => group.test(password)).length >= 3;
}

export const concordPolicies = {
  terms: 'https://concordvoice.com/terms',
  privacy: 'https://concordvoice.com/privacy-policy',
};

function policyLink(value: unknown, fallback: string): string {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    /[\s\\]/.test(value)
  ) {
    return fallback;
  }
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (
      !value.startsWith('https://') ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !host.includes('.') ||
      host.endsWith('.localhost') ||
      !/[a-z]$/.test(host)
    )
      return fallback;
    return url.href;
  } catch {
    return fallback;
  }
}

/** Self-hosted servers can require a one-time invite to create an account. */
export function serviceInviteRequired(payload: unknown): boolean {
  const auth = (payload as { auth?: { serviceInviteRequired?: unknown } } | null)
    ?.auth;
  return auth?.serviceInviteRequired === true;
}

export function registrationPolicies(payload: unknown) {
  const auth = (
    payload as {
      auth?: {
        termsUrl?: unknown;
        privacyPolicyUrl?: unknown;
        mfaRequiredAtSignup?: unknown;
      };
    } | null
  )?.auth;
  return {
    terms: policyLink(auth?.termsUrl, concordPolicies.terms),
    privacy: policyLink(auth?.privacyPolicyUrl, concordPolicies.privacy),
    mfaRequired: auth?.mfaRequiredAtSignup === true,
  };
}
