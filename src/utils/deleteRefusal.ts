/**
 * Pure mapper from a refused single-message DELETE onto a UI view.
 * Ported from Desktop desktop/src/renderer/services/messaging/deleteRefusal.ts
 * without Desktop-only step-up hook dependencies.
 */

export type DeleteRefusalView =
  | { view: 'confirm'; methods: string[] }
  | { view: 'password'; error?: string }
  | { view: 'enroll' }
  | { view: 'wait'; reason: 'requests' | 'verification'; retryAfterSeconds?: number }
  | { view: 'unavailable' }
  | { view: 'failed'; message?: string; retryAfterSeconds?: number };

const TOO_MANY_VERIFICATION_ATTEMPTS = 'Too many verification attempts';

function parseRetryAfter(header: string | null): number | undefined {
  if (header === null) return undefined;
  const trimmed = header.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function bodyErrorText(rawBody: unknown): string | undefined {
  const err = asRecord(rawBody).error;
  if (typeof err !== 'string') return undefined;
  const trimmed = err.trim();
  return trimmed === '' ? undefined : trimmed;
}

function parseMethods(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function fromForbiddenBody(
  rawBody: unknown,
  retryAfterSeconds: number | undefined,
): DeleteRefusalView {
  const body = asRecord(rawBody);
  const code = typeof body.code === 'string' ? body.code : '';
  if (
    body.mfa_enrollment_required === true ||
    code === 'enrollment_required' ||
    code === 'MFA_ENROLLMENT_REQUIRED'
  ) {
    return { view: 'enroll' };
  }
  // Every soft-lock 403 also carries delete_rate_limited, so check it last.
  if (body.password_required === true || code === 'password_required') {
    return { view: 'password' };
  }
  if (
    body.delete_rate_limited === true ||
    body.mfa_required === true ||
    code === 'mfa_required' ||
    code === 'delete_rate_limited'
  ) {
    return { view: 'confirm', methods: parseMethods(body.methods) };
  }
  return {
    view: 'failed',
    message: bodyErrorText(rawBody),
    retryAfterSeconds,
  };
}

/**
 * Maps a non-2xx response from `DELETE /dm/conversations/:cid/messages/:id`
 * or `DELETE /messages/:id` onto a structured refusal view.
 */
export function toDeleteRefusalView(
  status: number,
  rawBody: unknown,
  retryAfterHeader: string | null,
): DeleteRefusalView {
  const retryAfterSeconds = parseRetryAfter(retryAfterHeader);

  if (status === 429) {
    const body = asRecord(rawBody);
    const reason: 'requests' | 'verification' =
      body.step_up_budget_exhausted === true ||
      body.code === 'step_up_budget_exhausted' ||
      bodyErrorText(rawBody) === TOO_MANY_VERIFICATION_ATTEMPTS
        ? 'verification'
        : 'requests';
    return { view: 'wait', reason, retryAfterSeconds };
  }

  if (status === 503) {
    return { view: 'unavailable' };
  }

  if (status === 403) {
    return fromForbiddenBody(rawBody, retryAfterSeconds);
  }

  return {
    view: 'failed',
    message: bodyErrorText(rawBody),
    retryAfterSeconds,
  };
}

/** Concise user-facing message for a refused message deletion. */
export function describeDeleteRefusal(view: DeleteRefusalView): string {
  switch (view.view) {
    case 'confirm':
      return 'Extra verification is required to delete more messages right now.';
    case 'password':
      return 'Confirm your password to delete this message.';
    case 'enroll':
      return 'Set up an authenticator app or security key before deleting more messages.';
    case 'wait': {
      const wait =
        view.retryAfterSeconds !== undefined
          ? ` Try again in ${view.retryAfterSeconds}s.`
          : ' Try again in a moment.';
      const prefix =
        view.reason === 'verification'
          ? 'Too many verification attempts.'
          : 'You are deleting messages too quickly.';
      return `${prefix}${wait}`;
    }
    case 'unavailable':
      return 'Delete verification is temporarily unavailable. Nothing was deleted.';
    case 'failed':
      return view.message ?? "Couldn't delete this message.";
  }
}
