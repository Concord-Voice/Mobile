/**
 * The split credential (ADR-0051): settings of a sign-in name, and new credentials for the
 * flows that set a password. One password makes three independent values in native code:
 * `auth` proves the sign-in, the wrap key protects the account key, and the preferences key
 * protects the settings. Only `auth` ever leaves this device.
 */
import { z } from 'zod';
import {
  type AuthText,
  createIdentityKey,
  deriveSplitCredential,
  type KeyHandle,
  parseCredentialDescriptor,
  type ParsedCredentialDescriptor,
  publicKeySpki,
  randomBase64,
  releaseKey,
  rewrapIdentityWithSplitWrapKey,
  unwrapIdentityWithSplitWrapKey,
} from '../ConcordCrypto';
import type { ConcordApi } from '../core/ConcordApi';
import { isRegistrationPasswordValid } from '../core/registration';
import {
  claimRealm,
  type SavedServer,
  SignInStoppedError,
} from './accountMemory';

export const SPLIT_PROTOCOL = 'split-auth-wrap-v1';

/** One error for every refused value: the server learns nothing from which check failed. */
export class CredentialError extends SignInStoppedError {
  constructor() {
    super('This server sent sign-in details that this app cannot use.');
    this.name = 'CredentialError';
  }
}

export const SERVER_TOO_OLD =
  'This server needs an update before this version of Concord Voice can use it. Ask the person who runs the server to update it.';

/** Standard base64 of exactly 16 or 32 bytes, in its canonical form only. */
export const bytes16 = z.string().regex(/^[A-Za-z0-9+/]{21}[AQgw]==$/);
export const bytes32 = z
  .string()
  .regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/);

export function releaseBestEffort(
  ...handles: readonly (KeyHandle | null | undefined)[]
): void {
  for (const handle of handles) if (handle) releaseKey(handle).catch(() => {});
}

export type Descriptor = ParsedCredentialDescriptor & { readonly text: string };

/** Accepts only the canonical text of a descriptor for `realm`. */
async function parseDescriptor(
  text: string,
  realm: string,
): Promise<Descriptor> {
  try {
    return { ...(await parseCredentialDescriptor(realm, text)), text };
  } catch {
    throw new CredentialError();
  }
}

/** The realm that a descriptor names. `parseDescriptor` then checks the whole text. */
function realmOf(text: string): string {
  try {
    const fields: unknown = JSON.parse(text);
    if (Array.isArray(fields) && typeof fields[1] === 'string')
      return fields[1];
  } catch {
    // Reported below.
  }
  throw new CredentialError();
}

export type CredentialSettings = {
  readonly descriptor: Descriptor;
  readonly legacySalt: string;
  readonly nonce: string;
};

const SettingsAnswer = z.object({
  credential_descriptor: z.string().max(256),
  legacy_salt: bytes16,
  // Literals: the app never uses cost values that a server chose.
  legacy_kdf: z.object({
    alg: z.literal('argon2id'),
    memory_kib: z.literal(65536),
    iterations: z.literal(3),
    parallelism: z.literal(4),
  }),
  nonce: bytes32,
});

/** Where a sign-in goes, and whether it still is the one that the user waits for. */
export type SignInContext = {
  readonly api: ConcordApi;
  /** The address of the saved session on this device, if there is one. */
  readonly savedServer: SavedServer;
  /** Throws when the user went on to something else. */
  readonly assertCurrent: () => void;
};

/** The field that carries a sign-in name. Both requests must send the same text. */
export const nameField = (name: string): Readonly<Record<string, string>> =>
  name.includes('@') ? { email: name } : { identifier: name };

/**
 * The first request of every password flow. It checks every value and that this is the
 * server this device knows. Derive nothing from the password before it returned.
 */
export async function fetchCredentialSettings(
  name: string,
  { api, savedServer, assertCurrent }: SignInContext,
): Promise<CredentialSettings> {
  const answer = await api.credentialSettings(nameField(name));
  assertCurrent();
  if (answer === null) throw new SignInStoppedError(SERVER_TOO_OLD);
  const parsed = SettingsAnswer.safeParse(answer);
  if (!parsed.success) throw new CredentialError();
  const text = parsed.data.credential_descriptor;
  const descriptor = await parseDescriptor(text, realmOf(text));
  await claimRealm(api.apiOrigin, descriptor.realm, savedServer);
  assertCurrent();
  return {
    descriptor,
    legacySalt: parsed.data.legacy_salt,
    nonce: parsed.data.nonce,
  };
}

/** An account key under a new credential, with the fields that every request sends for it. */
export type WrappedAccountKey = {
  readonly descriptor: Descriptor;
  readonly auth: AuthText;
  readonly wrapKeyHandle: KeyHandle;
  readonly preferencesKeyHandle: KeyHandle;
  readonly wrapped: string;
  readonly fields: KeyFields;
};

export type KeyFields = {
  readonly wrapped_private_key: string;
  readonly key_derivation_salt: string;
  readonly key_derivation_alg: typeof SPLIT_PROTOCOL;
  readonly credential_descriptor: string;
};

/**
 * Wraps the account key under a new credential and opens the result again: the request
 * overwrites the only copy under the password, and the server sees only its size.
 */
export async function wrapUnderNewCredential(
  privateKey: KeyHandle,
  publicKey: string,
  password: string,
  realm: string,
  generation: number,
): Promise<WrappedAccountKey> {
  // The server never proposes the subject or the salt.
  const text = JSON.stringify([
    SPLIT_PROTOCOL,
    realm,
    await randomBase64(32),
    generation,
    await randomBase64(16),
    65536,
    3,
    4,
  ]);
  const descriptor = await parseDescriptor(text, realm);
  const derived = await deriveSplitCredential(password, text, realm);
  try {
    const wrapped = await rewrapIdentityWithSplitWrapKey(
      privateKey,
      derived.wrapKeyHandle,
    );
    const again = await unwrapIdentityWithSplitWrapKey(
      wrapped,
      derived.wrapKeyHandle,
    );
    releaseBestEffort(again.privateKeyHandle);
    if (again.publicKeySpkiBase64 !== publicKey)
      throw new Error('The new wrapped key does not open.');
    return {
      descriptor,
      auth: derived.authProofBase64Url,
      wrapKeyHandle: derived.wrapKeyHandle,
      preferencesKeyHandle: derived.preferencesKeyHandle,
      wrapped,
      fields: {
        wrapped_private_key: wrapped,
        key_derivation_salt: descriptor.saltBase64,
        key_derivation_alg: SPLIT_PROTOCOL,
        credential_descriptor: text,
      },
    };
  } catch (error) {
    releaseBestEffort(derived.wrapKeyHandle, derived.preferencesKeyHandle);
    throw error;
  }
}

export type NewAccountKey = WrappedAccountKey & {
  readonly privateKeyHandle: KeyHandle;
  readonly publicKey: string;
};

/** The rule that the server cannot apply to a password it never sees. */
function requireStrongPassword(password: string): void {
  if (!isRegistrationPasswordValid(password))
    throw new SignInStoppedError(
      'Use at least 12 characters and three of these: uppercase letters, lowercase letters, numbers, special characters.',
    );
}

/** A new account key under a new credential. */
export async function newAccountKey(
  password: string,
  realm: string,
  generation: number,
): Promise<NewAccountKey> {
  requireStrongPassword(password);
  const { privateKeyHandle, publicKeySpkiBase64: publicKey } =
    await createIdentityKey();
  try {
    const wrapped = await wrapUnderNewCredential(
      privateKeyHandle,
      publicKey,
      password,
      realm,
      generation,
    );
    return { ...wrapped, privateKeyHandle, publicKey };
  } catch (error) {
    releaseBestEffort(privateKeyHandle);
    throw error;
  }
}

/** What a recovery answer says about the account, checked by `recoveredAccountFields`. */
export type RecoveredAccount = {
  readonly credential?: unknown;
  readonly publicKey?: string;
};

const CredentialState = z.object({
  protocol: z.enum(['legacy', SPLIT_PROTOCOL]),
  descriptor: z.string().max(256).optional(),
  realm: z.string(),
  next_generation: z.number().int().positive(),
  account_key_generation: z.number().int().positive(),
});

/**
 * The key part of `/auth/recovery/reset-password` and `/auth/recovery/reset-account`. With
 * `privateKey` the account keeps its key, which must be the one that it has now.
 */
export async function recoveredAccountFields(
  account: RecoveredAccount,
  password: string,
  privateKey: KeyHandle | null,
  { api, savedServer, assertCurrent }: SignInContext,
): Promise<Readonly<Record<string, unknown>>> {
  requireStrongPassword(password);
  if (account.credential === undefined)
    throw new SignInStoppedError(SERVER_TOO_OLD);
  const parsed = CredentialState.safeParse(account.credential);
  if (!parsed.success) throw new CredentialError();
  const state = parsed.data;
  const current =
    state.protocol === SPLIT_PROTOCOL
      ? (await parseDescriptor(state.descriptor ?? '', state.realm)).generation
      : 0;
  if (state.next_generation !== current + 1) throw new CredentialError();
  await claimRealm(api.apiOrigin, state.realm, savedServer);
  assertCurrent();

  let made: WrappedAccountKey;
  let publicKey: Readonly<Record<string, string>> = {};
  if (privateKey) {
    if (!account.publicKey) throw new CredentialError();
    const recovered = await publicKeySpki(privateKey);
    if (recovered !== account.publicKey)
      throw new SignInStoppedError(
        'The recovered key does not belong to this account any more, or the server has replaced the key of the account. Ask the person who runs the server before you reset the account without it.',
      );
    made = await wrapUnderNewCredential(
      privateKey,
      recovered,
      password,
      state.realm,
      state.next_generation,
    );
  } else {
    const created = await newAccountKey(
      password,
      state.realm,
      state.next_generation,
    );
    releaseBestEffort(created.privateKeyHandle);
    publicKey = { public_key: created.publicKey };
    made = created;
  }
  // The reset makes no session, so nothing uses these keys here.
  releaseBestEffort(made.wrapKeyHandle, made.preferencesKeyHandle);
  assertCurrent();
  return {
    ...made.fields,
    ...publicKey,
    new_password: made.auth,
    account_key_generation: state.account_key_generation,
  };
}
