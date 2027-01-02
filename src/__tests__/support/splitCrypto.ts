/**
 * A stand-in for the native module with real relations between its values: a wrapped key
 * opens only under the key that wrapped it, and a released handle opens nothing. It uses
 * one cheap derivation for everything, so nothing here is secret. The native tests cover the real
 * algorithms (native/ConcordCrypto).
 *
 * Use: `jest.mock('../ConcordCrypto', () => jest.requireActual('./support/splitCrypto').native)`.
 */
import type { KeyHandle } from '../../ConcordCrypto';

declare const require: (id: string) => any;
declare const Buffer: {
  from(
    data: string,
    encoding?: string,
  ): { toString(encoding?: string): string };
};
export const { randomBytes, randomUUID, scryptSync } =
  require('node:crypto') as {
    randomBytes(count: number): { toString(encoding: string): string };
    randomUUID(): string;
    scryptSync(
      password: string,
      salt: string,
      length: number,
      options: { N: number },
    ): { toString(encoding: string): string };
  };

export const AUTHENTICATION_FAILED = 'E_CONCORD_CRYPTO_AUTHENTICATIONFAILED';
export const nativeError = (code: string) =>
  Object.assign(new Error('native'), { code });

/** The cost is low because only test passwords go in. */
const derived = (...parts: readonly string[]): string =>
  scryptSync(JSON.stringify(parts), 'test', 32, { N: 16 }).toString('base64');
const seal = (key: string, data: string): string =>
  Buffer.from(JSON.stringify([derived(key), data])).toString('base64');
function unseal(key: string, sealed: string): string {
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(sealed, 'base64').toString());
  } catch {
    parts = null;
  }
  if (!Array.isArray(parts) || parts[0] !== derived(key))
    throw nativeError(AUTHENTICATION_FAILED);
  return String(parts[1]);
}

/** Every live handle and what it holds. A finished flow must leave only what it uses. */
export const live = new Map<string, string>();
const open = (secret: string): string => {
  const handle = randomUUID().toUpperCase();
  live.set(handle, secret);
  return handle;
};
const read = (handle: string): string => {
  const secret = live.get(handle);
  if (secret === undefined) throw nativeError('E_CONCORD_CRYPTO_UNKNOWNHANDLE');
  return secret;
};

/** The stored account memory, and the public key that belongs to a private key. */
export const device = { memory: null as string | null };
export const spkiOf = (secret: string): string =>
  Buffer.from(`public key of ${derived('spki', secret)}`).toString('base64');

/** What the server has for a legacy account. */
export const legacyWrapSecret = (password: string, salt: string): string =>
  derived('legacy wrap', password, salt);
export const legacyPreferencesSecret = (password: string, salt: string) =>
  derived('legacy preferences', password, salt);
export const legacyProof = (
  password: string,
  salt: string,
  name: string,
  nonce: string,
  realm: string,
  subject: string,
): string => derived('proof', password, salt, name, nonce, realm, subject);
export const authOf = (password: string, descriptor: string): string =>
  derived('auth', password, descriptor)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace('=', '');
export const splitWrapSecret = (password: string, descriptor: string): string =>
  derived('wrap', password, descriptor);
export const sealed = { seal, unseal };
export const upgradeProof = (
  secret: string,
  ticket: string,
  fields: readonly string[],
): string => derived('upgrade', secret, ticket, ...fields);

export const descriptorOf = (
  realm: string,
  generation: number,
  subject = randomBytes(32).toString('base64'),
  salt = randomBytes(16).toString('base64'),
): string =>
  JSON.stringify([
    'split-auth-wrap-v1',
    realm,
    subject,
    generation,
    salt,
    65536,
    3,
    4,
  ]);

export const identityOf = (secret: string) => ({
  privateKeyHandle: open(secret) as KeyHandle,
  publicKeySpkiBase64: spkiOf(secret),
});

export const native = {
  // Accounts and credentials
  parseCredentialDescriptor: jest.fn(async (realm: string, text: string) => {
    const parts = JSON.parse(text) as unknown[];
    if (
      JSON.stringify(parts) !== text ||
      parts.length !== 8 ||
      parts[0] !== 'split-auth-wrap-v1' ||
      parts[1] !== realm ||
      parts[5] !== 65536
    )
      throw nativeError('E_CONCORD_CRYPTO_INVALIDINPUT');
    return {
      realm,
      subjectBase64: String(parts[2]),
      generation: Number(parts[3]),
      saltBase64: String(parts[4]),
      mKib: 65536,
      t: 3,
      p: 4,
    };
  }),
  deriveSplitCredential: jest.fn(
    async (password: string, text: string, _realm: string) => ({
      authProofBase64Url: authOf(password, text),
      wrapKeyHandle: open(splitWrapSecret(password, text)),
      preferencesKeyHandle: open(derived('preferences', password, text)),
    }),
  ),
  computeLegacyLoginProof: jest.fn(
    async (
      password: string,
      p: {
        legacySaltBase64: string;
        emailUtf8: string;
        nonceBase64: string;
        realm: string;
        subjectBase64: string;
      },
    ) =>
      legacyProof(
        password,
        p.legacySaltBase64,
        p.emailUtf8,
        p.nonceBase64,
        p.realm,
        p.subjectBase64,
      ),
  ),
  createIdentityKey: jest.fn(async () => identityOf(randomUUID())),
  rewrapIdentityWithSplitWrapKey: jest.fn(async (key: string, wrap: string) =>
    seal(read(wrap), read(key)),
  ),
  unwrapIdentityWithSplitWrapKey: jest.fn(
    async (wrapped: string, wrap: string) =>
      identityOf(unseal(read(wrap), wrapped)),
  ),
  unlockIdentityWithPreferences: jest.fn(
    async (password: string, salt: string, wrapped: string, _alg: string) => ({
      ...identityOf(unseal(legacyWrapSecret(password, salt), wrapped)),
      preferencesKeyHandle: open(legacyPreferencesSecret(password, salt)),
    }),
  ),
  reencryptBlob: jest.fn(async (data: string, from: string, to: string) =>
    seal(read(to), unseal(read(from), data)),
  ),
  openUpgradeChallenge: jest.fn(
    async (challenge: string, ticket: string, key: string) =>
      open(unseal(read(key) + ticket, challenge)),
  ),
  computeUpgradeProof: jest.fn(
    async (secret: string, ticket: string, fields: readonly string[]) =>
      upgradeProof(read(secret), ticket, fields),
  ),
  publicKeySpki: jest.fn(async (key: string) => spkiOf(read(key))),
  randomBase64: jest.fn(async (count: number) =>
    randomBytes(count).toString('base64'),
  ),
  sha256Base64: jest.fn(async (text: string) => derived(text)),
  unwrapKeysWithRecoveryKey: jest.fn(async () => ({
    ...identityOf('recovered key'),
    preferencesKeyHandle: open('recovered preferences'),
  })),
  releaseKey: jest.fn(async (handle: string) => {
    live.delete(handle);
  }),
  releaseAll: jest.fn(async () => live.clear()),

  // Storage
  loadAccountMemory: jest.fn(async () => device.memory),
  saveAccountMemory: jest.fn(async (record: string) => {
    device.memory = record;
  }),
  loadIdentityWithPreferences: jest.fn(
    async (_account: string, _reason: string) => ({
      ...identityOf('saved key'),
      preferencesKeyHandle: open('saved preferences') as string | null,
    }),
  ),
  persistIdentityWithPreferences: jest.fn(
    async (_key: string, _preferences: string | null, _account: string) => {},
  ),
  deleteIdentity: jest.fn(async (_account: string) => {}),
  loadSession: jest.fn(async (): Promise<string | null> => null),
  saveSession: jest.fn(async (_record: string) => {}),
  deleteSession: jest.fn(async () => {}),
  clearAttachments: jest.fn(async () => {}),

  // Session binding
  createSessionBindingKey: jest.fn(),
  signSessionRefreshProof: jest.fn(),
  deleteSessionBindingKey: jest.fn(async () => {}),
  deleteAllSessionBindingKeys: jest.fn(async () => {}),
  randomId: jest.fn(async () => '00000000-0000-4000-8000-000000000001'),
  nativeErrorCode: (error: unknown): string | null => {
    const code = (error as { code?: unknown } | null)?.code;
    return typeof code === 'string' && code.startsWith('E_CONCORD_CRYPTO')
      ? code
      : null;
  },
};
