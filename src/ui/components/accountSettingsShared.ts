/**
 * Shared helpers and styles for Settings › Account and Settings › Security.
 * Keeps secondary MFA challenge parsing, request mapping, and common form
 * chrome in one place to prevent drift across email/password screens.
 */
import type {
  ApiErrorDetails,
  SendSecondaryMFARequest,
} from '../../core/accountAuthContracts';
import { isSsoSupported } from '../../core/sso';
import type { SecondaryMFARequiredInfo } from '../../e2ee/passwordChange';
import type {
  SecondaryBackupEmail,
  SecondaryMfaMethod,
  SecondaryPhoneMfa,
  SendSecondaryCodeRequest,
} from './SecondaryMfaStep';

export interface SecondaryChallengeState {
  readonly challengeId: string;
  readonly methods: ReadonlyArray<SecondaryMfaMethod>;
  readonly backupEmails: ReadonlyArray<SecondaryBackupEmail>;
  readonly phoneMfa: SecondaryPhoneMfa | null;
}

export function extractSecondaryChallenge(
  details:
    | SecondaryMFARequiredInfo
    | ApiErrorDetails
    | Record<string, unknown>
    | undefined,
): SecondaryChallengeState | null {
  if (!details) return null;
  const raw =
    'raw' in details && details.raw && typeof details.raw === 'object'
      ? (details.raw as ApiErrorDetails)
      : (details as ApiErrorDetails);
  const challengeId =
    raw.secondary_challenge_id ??
    (typeof (details as Record<string, unknown>).challenge_id === 'string'
      ? ((details as Record<string, unknown>).challenge_id as string)
      : '');
  const methods =
    raw.secondary_methods ??
    (Array.isArray((details as Record<string, unknown>).methods)
      ? ((details as Record<string, unknown>).methods as ReadonlyArray<SecondaryMfaMethod>)
      : []);
  if (!challengeId || methods.length === 0) {
    return null;
  }
  const backupEmails = Array.isArray(raw.backup_emails)
    ? (raw.backup_emails as ReadonlyArray<SecondaryBackupEmail>)
    : [];
  const phoneMfa = (raw.phone_mfa as SecondaryPhoneMfa | null) ?? null;
  return {
    challengeId,
    methods: methods as ReadonlyArray<SecondaryMfaMethod>,
    backupEmails,
    phoneMfa,
  };
}

export function toSendSecondaryMfaRequest(
  req: SendSecondaryCodeRequest,
): SendSecondaryMFARequest {
  return {
    secondary_challenge_id: req.challenge_id,
    method: req.method,
    ...(req.backup_email_id ? { backup_email_id: req.backup_email_id } : {}),
    ...(req.route ? { route: req.route } : {}),
  };
}

export function getSsoReauthGuidance(action: string): string {
  const supported = isSsoSupported('google') || isSsoSupported('apple');
  if (supported) {
    return `Complete SSO re-authentication on the web Recovery Portal or Desktop app to ${action}.`;
  }
  return `Native SSO re-authentication is not yet available in this build. Please use the web Recovery Portal or Desktop app to ${action}.`;
}

export function isSsoOnlyAccount(
  profile:
    | Readonly<{ hasPassword?: boolean; authProvider?: string }>
    | null
    | undefined,
): boolean {
  if (!profile) return false;
  if (profile.hasPassword === false) return true;
  const provider = profile.authProvider?.toLowerCase();
  return (
    (provider === 'google' || provider === 'apple') &&
    profile.hasPassword !== true
  );
}

export function buildOptionalMfaArgs<T>(
  mfaCode: string,
  secondary?: Readonly<{ challengeId: string; credential: T }>,
): {
  mfaCode?: string;
  secondaryChallengeId?: string;
  secondaryMfa?: T;
} {
  const trimmed = mfaCode.trim();
  return {
    ...(trimmed ? { mfaCode: trimmed } : {}),
    ...(secondary
      ? {
          secondaryChallengeId: secondary.challengeId,
          secondaryMfa: secondary.credential,
        }
      : {}),
  };
}
