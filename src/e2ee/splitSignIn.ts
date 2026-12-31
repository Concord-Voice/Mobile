/**
 * Sign-in with the split credential, and the upgrade of a legacy account (ADR-0051). The
 * password never leaves this device.
 *
 * What breaks it: sending a legacy proof when this device cannot tell whether the account is
 * split; building a second submission for one upgrade ticket; remembering a key or a mark
 * before a key opened under the split credential.
 */
import { z } from 'zod';
import {
  type AuthText,
  computeLegacyLoginProof,
  computeUpgradeProof,
  deriveSplitCredential,
  type KeyHandle,
  nativeErrorCode,
  openUpgradeChallenge,
  randomBase64,
  reencryptBlob,
  type UnlockedIdentity,
  unlockIdentityWithPreferences,
} from '../ConcordCrypto';
import type { LoginKeys } from '../core/ConcordApi';
import {
  confirmNewAccount,
  recallAccount,
  SignInStoppedError,
} from './accountMemory';
import {
  bytes16,
  bytes32,
  CredentialError,
  type CredentialSettings,
  fetchCredentialSettings,
  nameField,
  releaseBestEffort,
  type SignInContext,
  SPLIT_PROTOCOL,
  type WrappedAccountKey,
  wrapUnderNewCredential,
} from './splitCredential';

/** One sign-in. A nonce works once, so each attempt starts at the settings request. */
export type SignInAttempt = {
  /** Exactly as typed, trimmed: the settings, the sign-in and the proof use the same text. */
  readonly name: string;
  readonly settings: CredentialSettings;
  readonly auth: AuthText;
  readonly wrapKeyHandle: KeyHandle;
  readonly preferencesKeyHandle: KeyHandle;
  readonly legacyProof: string;
  /** `legacyProof` is random, so an honest server cannot offer an upgrade. */
  readonly decoy: boolean;
  /** For the upgrade: the salt of the old wrapping key arrives only in the offer. */
  readonly password: string;
  /** The second sign-in, after a completed upgrade. */
  readonly upgraded: boolean;
};

export const releaseAttempt = (attempt: SignInAttempt): void =>
  releaseBestEffort(attempt.wrapKeyHandle, attempt.preferencesKeyHandle);

const AUTHENTICATION_FAILED = 'E_CONCORD_CRYPTO_AUTHENTICATIONFAILED';
export const opensNothing = (error: unknown): boolean =>
  nativeErrorCode(error) === AUTHENTICATION_FAILED;

export const KEY_DOES_NOT_OPEN =
  'The server accepted your password, but it does not open the encryption key of this account. Ask the person who runs the server whether the key changed. To recover the account, use "Forgot password?".';
const OTHER_KEY =
  'The encryption key of this account is not the one that this device knows. Another device may have replaced it, or the server may have. The app stopped before it changed anything. Ask the person who runs the server before you reset the account.';
const ENROLLMENT_PENDING =
  'This account is changing its encryption keys on another device. Finish that first, then sign in again.';
const RESULT_UNKNOWN =
  'The app could not confirm that your account was updated. Check your connection, then sign in again.';
export const UPGRADE_FAILED =
  'The server did not accept the update of your account. Nothing was changed. Try again later.';
export const REFUSED_USERNAME =
  'Wrong email, password or code. If this username belonged to another account before, sign in with the email address.';
const RATE_LIMITED =
  'Too many sign-in attempts. Wait 15 minutes, then try again.';

export async function prepareSignIn(
  name: string,
  password: string,
  context: SignInContext,
): Promise<SignInAttempt> {
  const settings = await fetchCredentialSettings(name, context);
  const { descriptor } = settings;
  const { split } = await recallAccount(context.api.apiOrigin, [name]);
  const derived = await deriveSplitCredential(
    password,
    descriptor.text,
    descriptor.realm,
  );
  try {
    // Also for a split account: the time to the request must not show what the app knows.
    const proof = await computeLegacyLoginProof(password, {
      mKib: 65536,
      t: 3,
      p: 4,
      legacySaltBase64: settings.legacySalt,
      realm: descriptor.realm,
      subjectBase64: descriptor.subjectBase64,
      emailUtf8: name,
      nonceBase64: settings.nonce,
    });
    const legacyProof = split ? await randomBase64(32) : proof;
    context.assertCurrent();
    return {
      name,
      settings,
      auth: derived.authProofBase64Url,
      wrapKeyHandle: derived.wrapKeyHandle,
      preferencesKeyHandle: derived.preferencesKeyHandle,
      legacyProof,
      decoy: split,
      password: split ? '' : password,
      upgraded: false,
    };
  } catch (error) {
    releaseBestEffort(derived.wrapKeyHandle, derived.preferencesKeyHandle);
    throw error;
  }
}

/** The fields that a sign-in request has in place of the password. */
export const signInFields = (
  attempt: SignInAttempt,
): Readonly<Record<string, string>> => ({
  ...nameField(attempt.name),
  auth: attempt.auth,
  legacy_proof: attempt.legacyProof,
  nonce: attempt.settings.nonce,
});

/** The keys of a session answer must belong to the descriptor that this attempt used. */
export function requireSplitKeys(
  attempt: SignInAttempt,
  keys: LoginKeys,
): void {
  if (
    keys.keyDerivationAlg !== SPLIT_PROTOCOL ||
    keys.keyDerivationSalt !== attempt.settings.descriptor.saltBase64
  )
    throw new CredentialError();
}

/** In the order that the proof binds them. */
const DOCUMENTS = [
  'preferences',
  'saved_gifs',
  'friend_organization',
  'link_preview_policy',
  'presence_overrides',
] as const;

const StoredDocument = z.object({
  version: z
    .string()
    .regex(/^(?:0|[1-9]\d{0,15})$/)
    .refine(version => Number.isSafeInteger(Number(version))),
  encrypted_data: z.string(),
});

const Offer = z.object({
  ticket: bytes32,
  challenge: z.string().min(1),
  account_id: z.string().min(1),
  public_key: z.string().min(1),
  wrapped_private_key: z.string().min(1),
  key_derivation_salt: bytes16,
  // Only an old account still has pbkdf2. Nothing derived with it leaves this device.
  key_derivation_alg: z.enum(['argon2id', 'pbkdf2']),
  credential_realm: z.string(),
  next_generation: z.literal(1),
  preferences: StoredDocument,
  saved_gifs: StoredDocument,
  friend_organization: StoredDocument,
  link_preview_policy: StoredDocument,
  presence_overrides: StoredDocument,
});
type Offer = z.infer<typeof Offer>;

/** The checks that need no key. A failure is an error of the server, never of the user. */
function checkOffer(body: unknown, attempt: SignInAttempt): Offer {
  const parsed = Offer.safeParse(body);
  if (
    !parsed.success ||
    attempt.decoy ||
    parsed.data.credential_realm !== attempt.settings.descriptor.realm ||
    parsed.data.key_derivation_salt === attempt.settings.legacySalt ||
    DOCUMENTS.some(
      name =>
        parsed.data[name].version === '0' &&
        parsed.data[name].encrypted_data !== '',
    )
  )
    throw new CredentialError();
  return parsed.data;
}

/** Checks that the opened key is the account's key as this device knows it. */
async function requireKnownKey(
  { publicKeySpkiBase64: publicKey }: UnlockedIdentity,
  offer: Offer,
  attempt: SignInAttempt,
  { api, assertCurrent }: SignInContext,
): Promise<void> {
  // The server supplies the id, so the typed name is looked up too.
  const known = await recallAccount(api.apiOrigin, [
    attempt.name,
    offer.account_id,
  ]);
  // A split account has no legacy key to offer.
  if (known.split) throw new CredentialError();
  if (
    publicKey !== offer.public_key ||
    known.publicKeys.some(key => key !== publicKey)
  )
    throw new SignInStoppedError(OTHER_KEY);
  if (known.serverKeys.length > 0 && !known.serverKeys.includes(publicKey)) {
    await confirmNewAccount();
    assertCurrent();
  }
}

/** A nonce, a tag and nothing else are 28 bytes, so anything shorter was never encrypted. */
const isCiphertext = (data: string): boolean =>
  data.length >= 40 &&
  data.length % 4 === 0 &&
  /^[A-Za-z0-9+/]+={0,2}$/.test(data);

/** The same bytes under the new key. Empty for one that nobody can read: the server then keeps it. */
async function moveDocument(
  data: string,
  from: KeyHandle,
  to: KeyHandle,
): Promise<string> {
  if (!isCiphertext(data)) return '';
  try {
    return await reencryptBlob(data, from, to);
  } catch (error) {
    if (opensNothing(error)) return '';
    throw error;
  }
}

async function buildSubmission(
  offer: Offer,
  legacy: UnlockedIdentity,
  next: WrappedAccountKey,
): Promise<Readonly<Record<string, unknown>>> {
  const fields: string[] = [
    offer.account_id,
    next.descriptor.text,
    next.auth,
    next.wrapped,
  ];
  const documents: Record<string, unknown> = {};
  for (const name of DOCUMENTS) {
    const { version, encrypted_data } = offer[name];
    const data = await moveDocument(
      encrypted_data,
      legacy.preferencesKeyHandle,
      next.preferencesKeyHandle,
    );
    fields.push(version, data);
    documents[name] = { expected_version: version, encrypted_data: data };
  }
  let secret: KeyHandle;
  try {
    secret = await openUpgradeChallenge(
      offer.challenge,
      offer.ticket,
      legacy.privateKeyHandle,
    );
  } catch {
    throw new CredentialError();
  }
  try {
    return {
      ticket: offer.ticket,
      account_id: offer.account_id,
      credential_descriptor: next.descriptor.text,
      auth: next.auth,
      wrapped_private_key: next.wrapped,
      ...documents,
      upgrade_proof: await computeUpgradeProof(secret, offer.ticket, fields),
    };
  } finally {
    releaseBestEffort(secret);
  }
}

type Outcome = 'completed' | 'sign-in-again';

/** `null` means that the answer decides nothing, so the same bytes may go out again. */
function readUpgradeAnswer(
  answer: { status: number; ok: boolean; data: unknown } | null,
  undecided: boolean,
): Outcome | null {
  if (!answer) return null;
  const { status, ok } = answer;
  const body = answer.data as { status?: unknown; code?: unknown } | null;
  if (ok) return body?.status === 'completed' ? 'completed' : null;
  if (status === 409 && body?.code === 'key_enrollment_pending')
    throw new SignInStoppedError(ENROLLMENT_PENDING);
  if (status === 401 || status === 409) return 'sign-in-again';
  if (status === 429) throw new SignInStoppedError(RATE_LIMITED);
  if (status < 500)
    throw new SignInStoppedError(undecided ? RESULT_UNKNOWN : UPGRADE_FAILED);
  return null;
}

const RETRY_DELAYS_MS = [1_000, 3_000, 9_000];

/** Sends the same submission until the server gives a clear answer. */
async function submitUpgrade(
  submission: Readonly<Record<string, unknown>>,
  { api, assertCurrent }: SignInContext,
): Promise<Outcome> {
  // An earlier attempt without a clear answer may have changed the account.
  let undecided = false;
  for (const delay of [...RETRY_DELAYS_MS, null]) {
    assertCurrent();
    const outcome = readUpgradeAnswer(
      await api.submitCredentialUpgrade(submission).catch(() => null),
      undecided,
    );
    if (outcome) return outcome;
    undecided = true;
    if (delay !== null)
      await new Promise<void>(resolve => {
        setTimeout(resolve, delay);
      });
  }
  throw new SignInStoppedError(RESULT_UNKNOWN);
}

/** Moves the account to a new credential. `null`: something changed, so the server refused. */
async function moveAccount(
  body: unknown,
  attempt: SignInAttempt,
  context: SignInContext,
): Promise<WrappedAccountKey | null> {
  const offer = checkOffer(body, attempt);
  let legacy: UnlockedIdentity;
  try {
    legacy = await unlockIdentityWithPreferences(
      attempt.password,
      offer.key_derivation_salt,
      offer.wrapped_private_key,
      offer.key_derivation_alg,
    );
  } catch (error) {
    throw opensNothing(error)
      ? new SignInStoppedError(KEY_DOES_NOT_OPEN)
      : error;
  }
  let next: WrappedAccountKey | null = null;
  try {
    await requireKnownKey(legacy, offer, attempt, context);
    next = await wrapUnderNewCredential(
      legacy.privateKeyHandle,
      legacy.publicKeySpkiBase64,
      attempt.password,
      attempt.settings.descriptor.realm,
      1,
    );
    const submission = await buildSubmission(offer, legacy, next);
    if ((await submitUpgrade(submission, context)) === 'completed') {
      const moved = next;
      next = null;
      return moved;
    }
    return null;
  } finally {
    releaseBestEffort(
      legacy.privateKeyHandle,
      legacy.preferencesKeyHandle,
      next?.wrapKeyHandle,
      next?.preferencesKeyHandle,
    );
  }
}

/**
 * Upgrades the account that `body` offers, and prepares the sign-in that must follow. That is
 * a second sign-in with the new credential, or a fresh one when the server refused because
 * something changed. Nothing is remembered here: the second sign-in does that. The caller
 * still owns `attempt`.
 */
export async function upgradeAccount(
  body: unknown,
  attempt: SignInAttempt,
  context: SignInContext,
): Promise<SignInAttempt> {
  const { name, password } = attempt;
  const next = await moveAccount(body, attempt, context);
  if (!next) return prepareSignIn(name, password, context);
  try {
    const settings = await fetchCredentialSettings(name, context);
    if (settings.descriptor.text !== next.descriptor.text)
      throw new CredentialError();
    return {
      name,
      settings,
      auth: next.auth,
      wrapKeyHandle: next.wrapKeyHandle,
      preferencesKeyHandle: next.preferencesKeyHandle,
      legacyProof: await randomBase64(32),
      decoy: true,
      password: '',
      upgraded: true,
    };
  } catch (error) {
    releaseBestEffort(next.wrapKeyHandle, next.preferencesKeyHandle);
    throw error;
  }
}
