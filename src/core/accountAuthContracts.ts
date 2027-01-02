/**
 * Account email, password, secondary MFA, and recovery API contracts.
 *
 * Uses the Hermes jitless-safe Zod 4 entrypoint (`../protocol/initZod`) so
 * runtime validation never invokes `new Function` in eval-free builds.
 */
import { z } from '../protocol/initZod';

export const ACCOUNT_AUTH_ENDPOINTS = {
  sendSecondaryMfaCode: '/users/me/account-change/secondary-mfa/send',
  sendForgotPasswordEmailCode: '/users/me/password/forgot/send-code',
  beginPrimaryEmailChange: '/users/me/email/begin',
  confirmPrimaryEmailChange: '/users/me/email/confirm',
  changePassword: '/users/me/password',
} as const;

export const WEBAUTHN_STEP_UP_PURPOSES = {
  passwordChange: 'account.password_change',
  passwordChangeSecondary: 'account.password_change_secondary',
  passwordForgotSupplemental: 'account.password_forgot_supplemental',
  emailChangeSecondary: 'account.email_change_secondary',
} as const;

export const SecondaryMFAMethodSchema = z.enum([
  'totp',
  'webauthn',
  'backup_email',
  'phone',
]);
export type SecondaryMFAMethod = z.infer<typeof SecondaryMFAMethodSchema>;

export const MaskedBackupEmailOfferSchema = z.object({
  id: z.string(),
  masked_email: z.string(),
});
export type MaskedBackupEmailOffer = z.infer<
  typeof MaskedBackupEmailOfferSchema
>;

export const PhoneMfaOfferSchema = z
  .object({
    masked_destination: z.string().regex(/^\+\*{4,11}\d{4}$/),
    routes: z
      .array(z.enum(['text', 'whatsapp']))
      .min(1)
      .max(2)
      .refine(routes => new Set(routes).size === routes.length),
  })
  .strict();
export type PhoneMfaOffer = z.infer<typeof PhoneMfaOfferSchema>;

export const SecondaryMFARequiredBodySchema = z.object({
  error: z.string(),
  code: z.literal('secondary_mfa_required'),
  secondary_challenge_id: z.string(),
  secondary_methods: z.array(SecondaryMFAMethodSchema),
  webauthn_purpose: z.string(),
  backup_emails: z.array(MaskedBackupEmailOfferSchema),
  phone_mfa: PhoneMfaOfferSchema.nullable().optional(),
});
export type SecondaryMFARequiredBody = z.infer<
  typeof SecondaryMFARequiredBodySchema
>;

export const AccountInRecoveryErrorBodySchema = z
  .object({
    error: z.string().optional(),
    code: z.string().optional(),
    error_code: z.string().optional(),
    portal_url: z.string().optional(),
  })
  .refine(
    data =>
      data.code === 'account_in_recovery' ||
      data.error_code === 'account_in_recovery',
  )
  .transform(data => ({
    code: 'account_in_recovery' as const,
    ...(typeof data.error === 'string' ? { error: data.error } : {}),
    ...(typeof data.portal_url === 'string'
      ? { portal_url: data.portal_url }
      : {}),
  }));
export type AccountInRecoveryErrorBody = z.infer<
  typeof AccountInRecoveryErrorBodySchema
>;

export const PostRecoveryCooldownErrorBodySchema = z
  .object({
    error: z.string().optional(),
    code: z.literal('post_recovery_cooldown'),
    cooldown_until: z.string().optional(),
    cooldown_ends_at: z.string().optional(),
  })
  .refine(
    data =>
      (typeof data.cooldown_until === 'string' &&
        data.cooldown_until.length > 0) ||
      (typeof data.cooldown_ends_at === 'string' &&
        data.cooldown_ends_at.length > 0),
  );
export type PostRecoveryCooldownErrorBody = z.infer<
  typeof PostRecoveryCooldownErrorBodySchema
>;

export const AccountRecoveryInProgressErrorBodySchema = z
  .object({
    error: z.string().optional(),
    code: z.string().optional(),
    error_code: z.string().optional(),
  })
  .refine(
    data =>
      data.code === 'account_recovery_in_progress' ||
      data.error_code === 'account_recovery_in_progress',
  );
export type AccountRecoveryInProgressErrorBody = z.infer<
  typeof AccountRecoveryInProgressErrorBodySchema
>;

export interface SendSecondaryMFARequest {
  secondary_challenge_id: string;
  method: 'backup_email' | 'phone';
  backup_email_id?: string;
  route?: 'text' | 'whatsapp';
}

export const SendSecondaryMFAResponseSchema = z.object({
  sent: z.literal(true),
  method: z.enum(['backup_email', 'phone']),
  expires_at: z.string(),
  retry_after: z.string(),
});
export type SendSecondaryMFAResponse = z.infer<
  typeof SendSecondaryMFAResponseSchema
>;

export const ForgotPasswordSendCodeResponseSchema = z.object({
  challenge_id: z.string(),
  masked_email: z.string(),
  expires_at: z.string(),
});
export type ForgotPasswordSendCodeResponse = z.infer<
  typeof ForgotPasswordSendCodeResponseSchema
>;

export const BeginPrimaryEmailChangeResponseSchema = z.object({
  change_id: z.string(),
  new_email: z.string().optional(),
  expires_at: z.string().optional(),
});
export type BeginPrimaryEmailChangeResponse = z.infer<
  typeof BeginPrimaryEmailChangeResponseSchema
>;

export const ConfirmPrimaryEmailChangeResponseSchema = z.object({
  email: z.string().optional(),
  email_verified: z.boolean().optional(),
  access_token: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().optional(),
});
export type ConfirmPrimaryEmailChangeResponse = z.infer<
  typeof ConfirmPrimaryEmailChangeResponseSchema
>;

export const ContinuationTokenPairSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().optional(),
});
export type ContinuationTokenPair = z.infer<typeof ContinuationTokenPairSchema>;

export type SupplementalMFACredential =
  | { method: 'email_code'; challenge_id: string; code: string }
  | { method: 'totp' | 'webauthn'; code: string }
  | { method: 'sso_reauth'; sso_reauth_token: string };

export type SecondaryMFACredential = {
  method: SecondaryMFAMethod;
  code: string;
};

export interface ApiErrorDetails {
  cooldown_until?: string;
  secondary_challenge_id?: string;
  secondary_methods?: SecondaryMFAMethod[];
  webauthn_purpose?: string;
  backup_emails?: MaskedBackupEmailOffer[];
  phone_mfa?: PhoneMfaOffer | null;
  retry_after?: string;
  portal_url?: string;
}

function asRecord(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  return body as Record<string, unknown>;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function extractRefusalCode(body: unknown): string | null {
  const rec = asRecord(body);
  if (!rec) return null;
  return nonEmptyString(rec.code) ?? nonEmptyString(rec.error_code) ?? null;
}

export function isAccountInRecoveryBody(body: unknown): boolean {
  const rec = asRecord(body);
  if (!rec) return false;
  return (
    rec.code === 'account_in_recovery' ||
    rec.error_code === 'account_in_recovery'
  );
}

export function isAccountRecoveryInProgressBody(body: unknown): boolean {
  return AccountRecoveryInProgressErrorBodySchema.safeParse(body).success;
}

export function parsePostRecoveryCooldown(body: unknown): string | null {
  const parsed = PostRecoveryCooldownErrorBodySchema.safeParse(body);
  if (!parsed.success) return null;
  return (
    nonEmptyString(parsed.data.cooldown_until) ??
    nonEmptyString(parsed.data.cooldown_ends_at) ??
    null
  );
}

export function parseSecondaryMfaRequired(
  body: unknown,
): SecondaryMFARequiredBody | null {
  const parsed = SecondaryMFARequiredBodySchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

export function parseContinuationTokenPair(
  body: unknown,
): ContinuationTokenPair | null {
  const parsed = ContinuationTokenPairSchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

function assignStringDetails(
  rec: Record<string, unknown>,
  details: ApiErrorDetails,
): void {
  const cooldownUntil =
    nonEmptyString(rec.cooldown_until) ?? nonEmptyString(rec.cooldown_ends_at);
  if (cooldownUntil) details.cooldown_until = cooldownUntil;

  const challengeId = nonEmptyString(rec.secondary_challenge_id);
  if (challengeId) details.secondary_challenge_id = challengeId;

  const webauthnPurpose = nonEmptyString(rec.webauthn_purpose);
  if (webauthnPurpose) details.webauthn_purpose = webauthnPurpose;

  const retryAfter = nonEmptyString(rec.retry_after);
  if (retryAfter) details.retry_after = retryAfter;

  const portalUrl = nonEmptyString(rec.portal_url);
  if (portalUrl) details.portal_url = portalUrl;
}

function assignStructuredDetails(
  rec: Record<string, unknown>,
  details: ApiErrorDetails,
): void {
  const methods = z.array(SecondaryMFAMethodSchema).safeParse(rec.secondary_methods);
  if (methods.success) details.secondary_methods = methods.data;

  const backups = z.array(MaskedBackupEmailOfferSchema).safeParse(rec.backup_emails);
  if (backups.success) details.backup_emails = backups.data;

  if (rec.phone_mfa === null) {
    details.phone_mfa = null;
  } else if (rec.phone_mfa !== undefined) {
    const phone = PhoneMfaOfferSchema.safeParse(rec.phone_mfa);
    if (phone.success) details.phone_mfa = phone.data;
  }
}

/**
 * Extracts only allowlisted structured metadata from an API error body.
 * Never includes raw server `error` message text in the returned object.
 */
export function extractApiErrorDetails(
  body: unknown,
): ApiErrorDetails | undefined {
  const rec = asRecord(body);
  if (!rec) return undefined;

  const details: ApiErrorDetails = {};
  assignStringDetails(rec, details);
  assignStructuredDetails(rec, details);

  return Object.keys(details).length > 0 ? details : undefined;
}

/**
 * Parses a `retry_after` value (numeric seconds or RFC 3339 timestamp) into
 * an epoch-millisecond deadline.
 */
export function parseRetryAfterTimestampMs(
  raw: string | undefined | null,
  nowMs: number = Date.now(),
): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^-\d/.test(trimmed)) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0
      ? nowMs + Math.round(seconds * 1000)
      : null;
  }

  const parsedMs = Date.parse(trimmed);
  return Number.isFinite(parsedMs) ? parsedMs : null;
}
