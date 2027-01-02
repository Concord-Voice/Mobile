/**
 * Split-credential password change and forgot-password E2EE reset flows (ADR-0051).
 *
 * Only the derived `auth` proof leaves this device. Plaintext passwords are never sent
 * to the server, never logged, and newly derived key handles are released on every
 * non-accepted path.
 */
import {
  type AuthText,
  deriveSplitCredential,
  type KeyHandle,
} from '../ConcordCrypto';
import { ApiError, type ConcordApi } from '../core/ConcordApi';
import { isRegistrationPasswordValid } from '../core/registration';
import { type SavedServer, SignInStoppedError } from './accountMemory';
import {
  type Descriptor,
  fetchCredentialSettings,
  newAccountKey,
  releaseBestEffort,
  SPLIT_PROTOCOL,
  wrapUnderNewCredential,
} from './splitCredential';

export type SecondaryMFAMethod = 'totp' | 'webauthn' | 'backup_email' | 'phone';

export interface SecondaryMFACredential {
  readonly method: SecondaryMFAMethod;
  readonly code: string;
}

export type SupplementalMFACredential =
  | {
      readonly method: 'email_code';
      readonly challenge_id: string;
      readonly code: string;
    }
  | {
      readonly method: 'totp' | 'webauthn';
      readonly code: string;
    }
  | {
      readonly method: 'sso_reauth';
      readonly sso_reauth_token: string;
    };

export interface ContinuationTokenPair {
  readonly access_token: string;
  readonly refresh_token: string;
}

export interface SecondaryMFARequiredInfo {
  readonly challenge_id?: string;
  readonly methods?: readonly SecondaryMFAMethod[];
  readonly masked_destination?: string;
  readonly expires_at?: string;
  readonly raw?: Readonly<Record<string, unknown>>;
}

interface OptionalMfaFields {
  readonly mfa_code?: string;
  readonly secondary_challenge_id?: string;
  readonly secondary_mfa?: SecondaryMFACredential;
}

export type PasswordChangeRequestBody = OptionalMfaFields &
  Readonly<Record<'current_password' | 'new_password', AuthText>> & {
    readonly wrapped_private_key: string;
    readonly key_derivation_salt: string;
    readonly key_derivation_alg: typeof SPLIT_PROTOCOL;
    readonly credential_descriptor: string;
  };

export type ForgotPasswordResetRequestBody = OptionalMfaFields &
  Readonly<Record<'new_password', AuthText>> & {
    readonly wrapped_private_key: string;
    readonly key_derivation_salt: string;
    readonly key_derivation_alg: typeof SPLIT_PROTOCOL;
    readonly credential_descriptor: string;
    readonly account_key_generation: number;
    readonly public_key: string;
    readonly forgot_password: true;
    readonly e2ee_reset: true;
    readonly acknowledge_data_loss: true;
    readonly supplemental_mfa: SupplementalMFACredential;
  };

export interface PasswordChangeApiLike {
  readonly apiOrigin: string;
  credentialSettings(name: Readonly<Record<string, string>>): Promise<unknown>;
  changePassword(
    body: PasswordChangeRequestBody | ForgotPasswordResetRequestBody,
  ): Promise<unknown>;
}

export type PasswordChangeFailure =
  | {
      readonly kind: 'secondary_mfa_required';
      readonly details: SecondaryMFARequiredInfo;
    }
  | {
      readonly kind: 'cooldown';
      readonly cooldownUntil: string | undefined;
    }
  | {
      readonly kind: 'in_recovery';
    }
  | {
      readonly kind: 'sso_reauth_required';
      readonly message: string;
    }
  | {
      readonly kind: 'refused';
      readonly code: string | undefined;
      readonly message: string;
      readonly status: number;
    }
  | {
      readonly kind: 'ambiguous_failure';
      readonly message: string;
    };

export type PasswordChangeResult =
  | {
      readonly kind: 'accepted';
      readonly continuation: ContinuationTokenPair | null;
      readonly descriptor: Descriptor;
      readonly wrapped: string;
      readonly wrapKeyHandle: KeyHandle;
      readonly preferencesKeyHandle: KeyHandle;
    }
  | PasswordChangeFailure;

export type ForgotPasswordResetResult =
  | {
      readonly kind: 'accepted';
      readonly continuation: ContinuationTokenPair | null;
      readonly descriptor: Descriptor;
      readonly wrapped: string;
      readonly publicKey: string;
      readonly privateKeyHandle: KeyHandle;
      readonly wrapKeyHandle: KeyHandle;
      readonly preferencesKeyHandle: KeyHandle;
    }
  | PasswordChangeFailure;

export interface PerformPasswordChangeInput {
  readonly api: PasswordChangeApiLike;
  readonly savedServer: SavedServer;
  readonly assertCurrent: () => void;
  readonly signInName: string;
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly privateKeyHandle: KeyHandle;
  readonly publicKeySpki: string;
  readonly mfaCode?: string;
  readonly secondaryChallengeId?: string;
  readonly secondaryMfa?: SecondaryMFACredential;
}

export interface PerformForgotPasswordResetInput {
  readonly api: PasswordChangeApiLike;
  readonly assertCurrent?: () => void;
  readonly newPassword: string;
  readonly realm: string;
  readonly accountKeyGeneration: number;
  readonly acknowledgeDataLoss: boolean;
  readonly supplementalMfa: SupplementalMFACredential;
  readonly mfaCode?: string;
  readonly secondaryChallengeId?: string;
  readonly secondaryMfa?: SecondaryMFACredential;
}

const WEAK_PASSWORD_MESSAGE =
  'Use at least 12 characters and three of these: uppercase letters, lowercase letters, numbers, special characters.';

const DATA_LOSS_ACK_MESSAGE =
  'You must acknowledge that resetting your encryption key cannot be undone before continuing.';

const AMBIGUOUS_FAILURE_MESSAGE =
  'Could not confirm whether your password was updated. Please sign in again to continue.';

const SECONDARY_MFA_METHODS = new Set<string>([
  'totp',
  'webauthn',
  'backup_email',
  'phone',
]);

function requireStrongPassword(password: string): void {
  if (!isRegistrationPasswordValid(password)) {
    throw new SignInStoppedError(WEAK_PASSWORD_MESSAGE);
  }
}

function asPlainRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function optionalNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function optionalMfaFields(input: {
  readonly mfaCode?: string;
  readonly secondaryChallengeId?: string;
  readonly secondaryMfa?: SecondaryMFACredential;
}): OptionalMfaFields {
  return {
    ...(input.mfaCode !== undefined ? { mfa_code: input.mfaCode } : {}),
    ...(input.secondaryChallengeId !== undefined
      ? { secondary_challenge_id: input.secondaryChallengeId }
      : {}),
    ...(input.secondaryMfa !== undefined
      ? { secondary_mfa: input.secondaryMfa }
      : {}),
  };
}

function parseContinuationTokenPair(
  response: unknown,
): ContinuationTokenPair | null {
  const record = asPlainRecord(response);
  if (!record) return null;
  const accessToken = optionalNonEmptyString(record.access_token);
  const refreshToken = optionalNonEmptyString(record.refresh_token);
  if (!accessToken || !refreshToken) return null;
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
  };
}

interface StructuredApiError {
  readonly status: number;
  readonly code: string | undefined;
  readonly details: Record<string, unknown> | null;
  readonly message: string;
}

function extractStructuredApiError(error: unknown): StructuredApiError | null {
  if (error instanceof ApiError) {
    const raw = error as ApiError & { details?: unknown };
    return {
      status: error.status,
      code: error.code,
      details: asPlainRecord(raw.details),
      message: error.message,
    };
  }
  const record = asPlainRecord(error);
  if (!record) return null;
  const status = record.status;
  if (
    typeof status !== 'number' ||
    !Number.isInteger(status) ||
    status < 100 ||
    status > 599
  ) {
    return null;
  }
  const code = optionalNonEmptyString(record.code);
  const fallbackMessage = code
    ? `Concord API ${status} ${code}`
    : `Concord API ${status}`;
  const message = optionalNonEmptyString(record.message) ?? fallbackMessage;
  return {
    status,
    code,
    details: asPlainRecord(record.details),
    message,
  };
}

function parseSecondaryMfaMethods(
  raw: unknown,
): SecondaryMFAMethod[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const methods = raw.filter(
    (item): item is SecondaryMFAMethod =>
      typeof item === 'string' && SECONDARY_MFA_METHODS.has(item),
  );
  return methods.length > 0 ? methods : undefined;
}

function extractSecondaryMfaDetails(
  details: Record<string, unknown> | null,
): SecondaryMFARequiredInfo {
  if (!details) return {};
  return {
    challenge_id: optionalNonEmptyString(details.challenge_id),
    methods: parseSecondaryMfaMethods(details.methods),
    masked_destination: optionalNonEmptyString(details.masked_destination),
    expires_at: optionalNonEmptyString(details.expires_at),
    raw: details,
  };
}

function extractCooldownUntil(
  details: Record<string, unknown> | null,
): string | undefined {
  if (!details) return undefined;
  return (
    optionalNonEmptyString(details.cooldown_until) ??
    optionalNonEmptyString(details.cooldownUntil) ??
    optionalNonEmptyString(details.retry_after)
  );
}

function normalizeErrorCode(code: string | undefined): string {
  return (code ?? '').trim().toLowerCase();
}

function classifyPasswordChangeError(error: unknown): PasswordChangeFailure {
  const apiError = extractStructuredApiError(error);
  if (!apiError) {
    return {
      kind: 'ambiguous_failure',
      message: AMBIGUOUS_FAILURE_MESSAGE,
    };
  }

  const normalized = normalizeErrorCode(apiError.code);
  if (normalized === 'secondary_mfa_required') {
    return {
      kind: 'secondary_mfa_required',
      details: extractSecondaryMfaDetails(apiError.details),
    };
  }
  if (normalized === 'post_recovery_cooldown') {
    return {
      kind: 'cooldown',
      cooldownUntil: extractCooldownUntil(apiError.details),
    };
  }
  if (
    normalized === 'account_in_recovery' ||
    normalized === 'account_recovery_in_progress'
  ) {
    return { kind: 'in_recovery' };
  }
  if (
    normalized === 'sso_reauth_required' ||
    normalized === 'sso_reauth_not_allowed'
  ) {
    return {
      kind: 'sso_reauth_required',
      message: apiError.message,
    };
  }
  if (
    apiError.status === 400 ||
    apiError.status === 401 ||
    apiError.status === 403 ||
    apiError.status === 409 ||
    apiError.status === 429
  ) {
    return {
      kind: 'refused',
      code: apiError.code,
      message: apiError.message,
      status: apiError.status,
    };
  }
  return {
    kind: 'ambiguous_failure',
    message: AMBIGUOUS_FAILURE_MESSAGE,
  };
}

async function deriveCurrentAuthProof(
  currentPassword: string,
  descriptor: Descriptor,
): Promise<AuthText> {
  const derived = await deriveSplitCredential(
    currentPassword,
    descriptor.text,
    descriptor.realm,
  );
  try {
    return derived.authProofBase64Url;
  } finally {
    releaseBestEffort(derived.wrapKeyHandle, derived.preferencesKeyHandle);
  }
}

export async function performPasswordChange(
  input: PerformPasswordChangeInput,
): Promise<PasswordChangeResult> {
  requireStrongPassword(input.newPassword);

  const settings = await fetchCredentialSettings(input.signInName, {
    api: input.api as unknown as ConcordApi,
    savedServer: input.savedServer,
    assertCurrent: input.assertCurrent,
  });

  const currentProof = await deriveCurrentAuthProof(
    input.currentPassword,
    settings.descriptor,
  );
  input.assertCurrent();

  const nextGeneration = settings.descriptor.generation + 1;
  const wrapped = await wrapUnderNewCredential(
    input.privateKeyHandle,
    input.publicKeySpki,
    input.newPassword,
    settings.descriptor.realm,
    nextGeneration,
  );

  let transferred = false;
  try {
    input.assertCurrent();
  } catch (error) {
    releaseBestEffort(wrapped.wrapKeyHandle, wrapped.preferencesKeyHandle);
    throw error;
  }

  try {
    const current = { auth: currentProof };
    const body: PasswordChangeRequestBody = {
      current_password: current.auth,
      new_password: wrapped.auth,
      wrapped_private_key: wrapped.fields.wrapped_private_key,
      key_derivation_salt: wrapped.fields.key_derivation_salt,
      key_derivation_alg: wrapped.fields.key_derivation_alg,
      credential_descriptor: wrapped.fields.credential_descriptor,
      ...optionalMfaFields(input),
    };
    const response = await input.api.changePassword(body);
    transferred = true;
    return {
      kind: 'accepted',
      continuation: parseContinuationTokenPair(response),
      descriptor: wrapped.descriptor,
      wrapped: wrapped.wrapped,
      wrapKeyHandle: wrapped.wrapKeyHandle,
      preferencesKeyHandle: wrapped.preferencesKeyHandle,
    };
  } catch (error) {
    return classifyPasswordChangeError(error);
  } finally {
    if (!transferred) {
      releaseBestEffort(wrapped.wrapKeyHandle, wrapped.preferencesKeyHandle);
    }
  }
}

export async function performForgotPasswordReset(
  input: PerformForgotPasswordResetInput,
): Promise<ForgotPasswordResetResult> {
  requireStrongPassword(input.newPassword);
  if (input.acknowledgeDataLoss !== true) {
    throw new SignInStoppedError(DATA_LOSS_ACK_MESSAGE);
  }

  const created = await newAccountKey(
    input.newPassword,
    input.realm,
    input.accountKeyGeneration,
  );

  let transferred = false;
  try {
    input.assertCurrent?.();
  } catch (error) {
    releaseBestEffort(
      created.privateKeyHandle,
      created.wrapKeyHandle,
      created.preferencesKeyHandle,
    );
    throw error;
  }

  try {
    const body: ForgotPasswordResetRequestBody = {
      new_password: created.auth,
      wrapped_private_key: created.fields.wrapped_private_key,
      key_derivation_salt: created.fields.key_derivation_salt,
      key_derivation_alg: created.fields.key_derivation_alg,
      credential_descriptor: created.fields.credential_descriptor,
      account_key_generation: input.accountKeyGeneration,
      public_key: created.publicKey,
      forgot_password: true,
      e2ee_reset: true,
      acknowledge_data_loss: true,
      supplemental_mfa: input.supplementalMfa,
      ...optionalMfaFields(input),
    };
    const response = await input.api.changePassword(body);
    transferred = true;
    return {
      kind: 'accepted',
      continuation: parseContinuationTokenPair(response),
      descriptor: created.descriptor,
      wrapped: created.wrapped,
      publicKey: created.publicKey,
      privateKeyHandle: created.privateKeyHandle,
      wrapKeyHandle: created.wrapKeyHandle,
      preferencesKeyHandle: created.preferencesKeyHandle,
    };
  } catch (error) {
    return classifyPasswordChangeError(error);
  } finally {
    if (!transferred) {
      releaseBestEffort(
        created.privateKeyHandle,
        created.wrapKeyHandle,
        created.preferencesKeyHandle,
      );
    }
  }
}
