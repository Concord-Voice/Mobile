/**
 * Typed errors for E2EE key-fetch failures.
 * Ported from Desktop desktop/src/renderer/services/e2ee/e2eeErrors.ts.
 */
export type E2EEKeyErrorCode =
  | 'NOT_MEMBER'
  | 'NO_KEY_YET'
  | 'REVOKED_EPOCH'
  | 'INVALID_REQUEST'
  | 'INTERNAL_ERROR'
  | 'MALFORMED_PAYLOAD';

export class E2EEKeyUnavailableError extends Error {
  constructor(
    public readonly code: E2EEKeyErrorCode,
    public readonly pending: boolean = false,
    public readonly successorEpoch?: number,
  ) {
    super(`E2EE key unavailable: ${code}`);
    this.name = 'E2EEKeyUnavailableError';
  }
}

export class E2EEInitTeardownError extends Error {
  constructor() {
    super('E2EE initialization aborted: keys were cleared during initialization');
    this.name = 'E2EEInitTeardownError';
  }
}

export function isPendingKeyError(err: unknown): boolean {
  return (
    err instanceof E2EEKeyUnavailableError &&
    err.code === 'NO_KEY_YET' &&
    err.pending === true
  );
}

export interface ErrorClassification {
  retryable: boolean;
  triggerRekey: boolean;
  uxMessage: string;
}

export function classifyError(err: unknown): ErrorClassification {
  if (!(err instanceof E2EEKeyUnavailableError)) {
    return {
      retryable: true,
      triggerRekey: false,
      uxMessage: 'Unable to send message',
    };
  }
  switch (err.code) {
    case 'NO_KEY_YET':
      return {
        retryable: err.pending,
        triggerRekey: false,
        uxMessage: err.pending ? 'Key not ready — retrying…' : 'Key unavailable',
      };
    case 'REVOKED_EPOCH':
      return {
        retryable: false,
        triggerRekey: true,
        uxMessage: 'Key rotated — re-establishing secure session…',
      };
    case 'NOT_MEMBER':
      return {
        retryable: false,
        triggerRekey: false,
        uxMessage: "You don't have access to this channel",
      };
    case 'MALFORMED_PAYLOAD':
      return {
        retryable: false,
        triggerRekey: false,
        uxMessage: 'Key unavailable — please try again',
      };
    case 'INVALID_REQUEST':
      return {
        retryable: false,
        triggerRekey: false,
        uxMessage: 'Invalid request',
      };
    case 'INTERNAL_ERROR':
      return {
        retryable: true,
        triggerRekey: false,
        uxMessage: 'Temporarily unavailable — retrying…',
      };
    default:
      return {
        retryable: false,
        triggerRekey: false,
        uxMessage: 'Unable to send message',
      };
  }
}

export class DMRotationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DMRotationError';
  }
}

export class E2EEEpochClaimStaleError extends Error {
  constructor(public readonly currentVersion: number) {
    super('key epoch claim is not the next epoch');
    this.name = 'E2EEEpochClaimStaleError';
  }
}
