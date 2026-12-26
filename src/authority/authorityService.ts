import {
  clearAllAuthorityState,
  loadAuthorityHead,
  loadRealmHighWater,
  nativeErrorCode,
  saveAuthorityHead,
  saveRealmHighWater,
} from '../ConcordCrypto';
import { b64d, b64e } from './bytes';
import { chainHeadBytes, genesisHead, parseChainHead, type ChainHead } from './heads';
import { safetyNumber } from './primitives';
import {
  verifyStatus,
  wrapKey,
  type AccountMemory,
  type VerifiedStatus,
} from './status';
import { ZERO_HW, type HighWater, type Trust } from './trust';

export class AuthorityTamperError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'AuthorityTamperError';
    this.code = code;
  }
}

export type VerifiedAccountResult = {
  verified: VerifiedStatus;
  wrappedRecipientSpkiBase64: string | null;
  safetyNumber: string | null;
  head: ChainHead;
};

function safeB64d(value: string): Uint8Array | null {
  try {
    return b64d(value);
  } catch {
    return null;
  }
}

function rethrowIfTamperOrRollback(err: unknown): never {
  const code = nativeErrorCode(err);
  if (
    code === 'E_CONCORD_CRYPTO_HEADTAMPERED' ||
    code === 'E_CONCORD_CRYPTO_ROLLBACKREFUSED'
  ) {
    throw new AuthorityTamperError(
      code,
      code === 'E_CONCORD_CRYPTO_HEADTAMPERED'
        ? 'Authority head integrity check failed'
        : 'Authority head rollback refused',
    );
  }
  throw err;
}

/** Formats an account's 12-group safety number, returning null for invalid inputs (never ''). */
export async function computeSafetyNumberForAccount(
  accountId: string,
  pinDigest: Uint8Array,
): Promise<string | null> {
  const value = await safetyNumber(accountId, pinDigest);
  return value.length > 0 ? value : null;
}

export async function loadVerifiedHeadOrGenesis(
  realmId: string,
  accountId: string,
): Promise<{ head: ChainHead; memory: AccountMemory; deviceHeadBase64: string | null }> {
  try {
    const stored = await loadAuthorityHead(realmId, accountId);
    if (!stored) {
      return {
        head: genesisHead(realmId, accountId),
        memory: {
          pin: new Uint8Array(0),
          everEnrolled: false,
          acceptedPin: new Uint8Array(0),
        },
        deviceHeadBase64: null,
      };
    }
    const parsed = await parseChainHead(b64d(stored.chainHeadBase64));
    if (!parsed) {
      throw new AuthorityTamperError(
        'E_CONCORD_CRYPTO_HEADTAMPERED',
        'Stored authority chain head could not be parsed',
      );
    }
    return {
      head: parsed,
      memory: {
        pin: stored.pinBase64 ? b64d(stored.pinBase64) : new Uint8Array(0),
        everEnrolled: stored.everEnrolled,
        acceptedPin: stored.acceptedPinBase64
          ? b64d(stored.acceptedPinBase64)
          : new Uint8Array(0),
      },
      deviceHeadBase64: stored.deviceHeadBase64,
    };
  } catch (err) {
    if (err instanceof AuthorityTamperError) throw err;
    rethrowIfTamperOrRollback(err);
  }
}

export async function loadRealmHighWaterOrZero(
  realmId: string,
): Promise<HighWater> {
  try {
    const hw = await loadRealmHighWater(realmId);
    if (!hw) return ZERO_HW;
    return { gen: hw.gen, serial: hw.serial, minValid: hw.minValid };
  } catch (err) {
    rethrowIfTamperOrRollback(err);
  }
}

function resolveNextPin(
  existingPin: Uint8Array,
  verifiedPin: Uint8Array,
  accepted: boolean,
): Uint8Array {
  if (existingPin.length > 0) return existingPin;
  return accepted ? verifiedPin : new Uint8Array(0);
}

async function persistAcceptedState(params: {
  realmId: string;
  accountId: string;
  headBytes: Uint8Array;
  deviceHeadBase64: string | null;
  everEnrolled: boolean;
  nextPin: Uint8Array;
  acceptedPin: Uint8Array;
  nextHw: HighWater;
}): Promise<void> {
  const {
    realmId,
    accountId,
    headBytes,
    deviceHeadBase64,
    everEnrolled,
    nextPin,
    acceptedPin,
    nextHw,
  } = params;
  try {
    await saveAuthorityHead({
      realmId,
      accountId,
      chainHeadBase64: b64e(headBytes),
      deviceHeadBase64,
      everEnrolled,
      pinBase64: nextPin.length > 0 ? b64e(nextPin) : '',
      acceptedPinBase64: acceptedPin.length > 0 ? b64e(acceptedPin) : '',
    });
    await saveRealmHighWater({
      realmId,
      gen: nextHw.gen,
      serial: nextHw.serial,
      minValid: nextHw.minValid,
    });
  } catch (err) {
    rethrowIfTamperOrRollback(err);
  }
}

/**
 * Verifies a signed account status against the persisted monotonic head and
 * realm high-water mark, persists any monotonic advance (never rolling back),
 * and returns the wrap-authorized recipient SPKI if allowed for new secrets.
 */
export async function verifyAndPersistAccountStatus(params: {
  realmId: string;
  accountId: string;
  trust: Trust;
  signedStatusBytes: Uint8Array;
  servedSpkiBase64: string;
  nowMs: number;
}): Promise<VerifiedAccountResult> {
  const { realmId, accountId, trust, signedStatusBytes, servedSpkiBase64, nowMs } =
    params;
  const loaded = await loadVerifiedHeadOrGenesis(realmId, accountId);
  const hw = await loadRealmHighWaterOrZero(realmId);
  const [verified, nextHw] = await verifyStatus(
    trust,
    hw,
    loaded.head,
    signedStatusBytes,
    loaded.memory,
    nowMs,
    'new-secret',
  );

  const accepted =
    verified.reason === 'ok' || verified.reason === 'ok_accepted_pin';
  const nextPin = resolveNextPin(loaded.memory.pin, verified.pin, accepted);
  const hasRootDigest =
    accepted &&
    verified.status !== null &&
    verified.status.active_root_digest.length > 0;
  const everEnrolled = loaded.memory.everEnrolled || hasRootDigest;
  const headBytes = chainHeadBytes(loaded.head);
  if (!headBytes) {
    throw new AuthorityTamperError(
      'E_CONCORD_CRYPTO_HEADTAMPERED',
      'Authority chain head could not be encoded',
    );
  }

  if (accepted) {
    await persistAcceptedState({
      realmId,
      accountId,
      headBytes,
      deviceHeadBase64: loaded.deviceHeadBase64,
      everEnrolled,
      nextPin,
      acceptedPin: loaded.memory.acceptedPin,
      nextHw,
    });
  }

  const spkiBytes = safeB64d(servedSpkiBase64);
  const wrappedSpki =
    accepted && spkiBytes ? await wrapKey(verified, spkiBytes) : null;
  const pinDigest =
    accepted && nextPin.length === 48 ? nextPin : new Uint8Array(0);
  const formattedSafetyNumber =
    pinDigest.length === 48
      ? await computeSafetyNumberForAccount(accountId, pinDigest)
      : null;

  return {
    verified,
    wrappedRecipientSpkiBase64: wrappedSpki ? b64e(wrappedSpki) : null,
    safetyNumber: formattedSafetyNumber,
    head: loaded.head,
  };
}

/**
 * Verifies persisted head integrity (failing closed on tamper/rollback) and
 * gates a CSK wrap strictly through authority/status.ts wrapKey().
 */
export async function verifyRecipientForWrap(
  realmId: string,
  accountId: string,
  servedSpkiBase64: string,
  verifiedStatus: VerifiedStatus,
): Promise<string | null> {
  // Always assert native head integrity before authorizing any wrap.
  await loadVerifiedHeadOrGenesis(realmId, accountId);
  const spkiBytes = safeB64d(servedSpkiBase64);
  if (!spkiBytes) return null;
  const allowed = await wrapKey(verifiedStatus, spkiBytes);
  return allowed ? b64e(allowed) : null;
}

export async function resetAllAuthorityState(): Promise<void> {
  await clearAllAuthorityState();
}
