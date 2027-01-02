/**
 * What this device knows about servers and accounts (ADR-0051): the realm of each server
 * address, which accounts use the split credential (by realm), and the public key of each
 * account (by address). One native record, never cleared by a sign-out.
 *
 * What breaks it: reading a failure as "nothing known". The app would then send a legacy
 * proof for a split account, which a hostile server can use to guess the password offline.
 */
import { Alert, AppState } from 'react-native';
import { z } from 'zod';
import {
  loadAccountMemory,
  saveAccountMemory,
  sha256Base64,
} from '../ConcordCrypto';

/** A sign-in that had to stop, with a message for the user. */
export class SignInStoppedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignInStoppedError';
  }
}

const REALM =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const names = z.string().regex(/^[A-Za-z0-9+/]{43}=$/);
const origin = z.string().regex(/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/);
const publicKey = z.string().regex(/^[A-Za-z0-9+/]{64,2048}={0,2}$/);

const Memory = z.strictObject({
  version: z.literal(1),
  /** Set after a reset: every address without a realm gets the question. */
  mustAsk: z.boolean(),
  realms: z.record(origin, z.string().regex(REALM)),
  /** realm -> hashes of the names of split accounts */
  split: z.record(z.string().regex(REALM), z.array(names)),
  /** address -> hash of the name -> public key */
  keys: z.record(origin, z.record(names, publicKey)),
});
type Memory = z.infer<typeof Memory>;

const EMPTY: Memory = {
  version: 1,
  mustAsk: false,
  realms: {},
  split: {},
  keys: {},
};

const UNREADABLE =
  'The app could not read what this device knows about your accounts, so it stopped. Restart the app and try again.';
const NOT_CONFIRMED =
  'The app stopped, because the identity of this server was not confirmed.';
const BAD_REALM = 'This server sent an identity that this app cannot use.';
const NOT_NEW =
  'The app stopped before it changed anything. If you used this account on this device before, another device or the server may have replaced its encryption key. Use "Forgot password?" to recover the account.';
const NOT_RESET =
  'What this device knew about your accounts is damaged. Sign-in needs it, so the app stopped. Sign in again to see the question.';
const NOT_STORED =
  'The app could not store the identity of this server on this device, so it stopped.';

/** One spelling for each address. `checkBaseUrl` has refused everything else. */
export function canonicalOrigin(address: string): string {
  const lower = address.toLowerCase();
  return lower.startsWith('https:')
    ? lower.replace(/:443$/, '')
    : lower.replace(/:80$/, '');
}

async function load(): Promise<Memory | 'damaged'> {
  const raw = await loadAccountMemory().catch(() => {
    throw new SignInStoppedError(UNREADABLE);
  });
  if (raw === null) return EMPTY;
  try {
    return Memory.parse(JSON.parse(raw));
  } catch {
    return 'damaged';
  }
}

async function loadIntact(): Promise<Memory> {
  const memory = await load();
  if (memory === 'damaged') throw new SignInStoppedError(NOT_RESET);
  return memory;
}

/** `async`, so that a record that does not fit the schema rejects like a failed write. */
const save = async (memory: Memory): Promise<void> =>
  saveAccountMemory(JSON.stringify(Memory.parse(memory)));

/** The same form for writing and looking up: trimmed and in lower case, as the server does it. */
const hashName = (scope: string, name: string): Promise<string> =>
  sha256Base64(`${scope}\n${name.trim().toLowerCase()}`);

/** One change at a time, so that none is lost between reading and writing the record. */
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

function ask(title: string, message: string, go: string): Promise<boolean> {
  // Android shows no question then, and never answers.
  if (AppState.currentState === 'background') return Promise.resolve(false);
  return new Promise(resolve => {
    Alert.alert(
      title,
      message,
      [
        {
          text: 'Do not continue',
          style: 'cancel',
          onPress: () => resolve(false),
        },
        { text: go, style: 'destructive', onPress: () => resolve(true) },
      ],
      { cancelable: false, onDismiss: () => resolve(false) },
    );
  });
}

const addressesOf = (memory: Memory, realm: string): string[] =>
  Object.keys(memory.realms).filter(at => memory.realms[at] === realm);

/** The server of the saved session, or `unknown` when there may be one that cannot be read. */
export type SavedServer = string | null;

/** Whether the user must confirm that `realm` belongs to `at`, and the words for it. */
function question(
  memory: Memory,
  at: string,
  realm: string,
  saved: SavedServer,
): { title: string; message: string } | null {
  const known = memory.realms[at];
  if (known === realm) return null;
  const elsewhere = addressesOf(memory, realm);
  if (known !== undefined) {
    const copied =
      elsewhere.length > 0
        ? `\n\nThis device knows the new identity from:\n${elsewhere.join('\n')}\nAnother server can copy an identity to get your sign-in.`
        : '';
    return {
      title: `${at} has a new identity`,
      message: `Identity on this device: ${known}\nIdentity it sends now: ${realm}\n\nThis happens when the server was installed again. It also happens when another server answers at this address. Continue only if you know that the server was replaced.${copied}`,
    };
  }
  if (elsewhere.length > 0)
    return {
      title: `Is ${at} the same server as one you already use?`,
      message: `It has the identity that this device knows from:\n${elsewhere.join('\n')}\n\nThis is normal when one server has two addresses. Another server can also copy this identity to get your sign-in. Continue only if both addresses belong to the same server.`,
    };
  // Also an address with only a remembered key: its server may have refused the saved session.
  const unclaimed = [
    ...(saved === null ? [] : [saved]),
    ...Object.keys(memory.keys),
  ].find(other => other !== at && memory.realms[other] === undefined);
  if (unclaimed === undefined && !memory.mustAsk) return null;
  let reason = 'What this device knew about your servers was reset.';
  if (unclaimed === 'unknown')
    reason = 'The app could not read which server your saved sign-in is for.';
  else if (unclaimed !== undefined)
    reason = `This device does not know the identity of ${unclaimed} yet.`;
  return {
    title: `Continue to ${at}?`,
    message: `${reason} So the app cannot tell whether ${at} uses the identity of another server. Continue only if you trust this address.`,
  };
}

/**
 * Checks that `realm` is the one this device knows for `address`, and asks the user when that
 * is not certain. `savedServer` is the address of the saved session, if there is one.
 * Nothing may be derived from the password before this returned.
 */
export function claimRealm(
  address: string,
  realm: string,
  savedServer: SavedServer,
): Promise<void> {
  const at = canonicalOrigin(address);
  const saved =
    savedServer === null || savedServer === 'unknown'
      ? savedServer
      : canonicalOrigin(savedServer);
  return exclusive(async () => {
    // Before any question: the text comes from the server, and the question shows it.
    if (!REALM.test(realm)) throw new SignInStoppedError(BAD_REALM);
    let memory = await load();
    if (memory === 'damaged') {
      const reset = await ask(
        'Reset what this device remembers about your accounts?',
        'This information is damaged. After a reset you can sign in again. Until you do, this device cannot notice a server that asks for an older, weaker sign-in or that replaced your account key. Reset it only if you trust the servers you sign in to.',
        'Reset',
      );
      if (!reset) throw new SignInStoppedError(NOT_RESET);
      memory = { ...EMPTY, mustAsk: true };
    }
    if (memory.realms[at] === realm) return;
    const asked = question(memory, at, realm, saved);
    if (asked && !(await ask(asked.title, asked.message, 'Continue')))
      throw new SignInStoppedError(NOT_CONFIRMED);
    await save({
      ...memory,
      realms: { ...memory.realms, [at]: realm },
    }).catch(() => {
      throw new SignInStoppedError(NOT_STORED);
    });
  });
}

export async function knowsRealm(address: string): Promise<boolean> {
  const memory = await loadIntact();
  return memory.realms[canonicalOrigin(address)] !== undefined;
}

export type KnownAccount = {
  readonly split: boolean;
  readonly publicKeys: readonly string[];
  /**
   * For a name that this device does not know: the key of every account of this server, and of
   * every address whose server is not known yet, because that can be this one.
   */
  readonly serverKeys: readonly string[];
};

/**
 * Whether the account with one of these names is split, and every public key remembered for
 * it, at this address and at the other addresses of the same realm. Throws when that is not
 * certain.
 */
export async function recallAccount(
  address: string,
  accountNames: readonly string[],
): Promise<KnownAccount> {
  const memory = await loadIntact();
  const realm = memory.realms[canonicalOrigin(address)];
  if (realm === undefined) throw new SignInStoppedError(NOT_STORED);
  const marks = memory.split[realm] ?? [];
  const addresses = addressesOf(memory, realm);
  const publicKeys = new Set<string>();
  let split = false;
  for (const name of accountNames) {
    if (marks.includes(await hashName(realm, name))) split = true;
    for (const at of addresses) {
      const key = memory.keys[at]?.[await hashName(at, name)];
      if (key !== undefined) publicKeys.add(key);
    }
  }
  return {
    split,
    publicKeys: [...publicKeys],
    serverKeys: Object.keys(memory.keys)
      .filter(at => (memory.realms[at] ?? realm) === realm)
      .flatMap(at => Object.values(memory.keys[at])),
  };
}

/**
 * Asks about an account whose name this device does not know, when it knows other accounts
 * that may be on the same server. A hostile server can hide the names of a known account, and then offer
 * another key for it.
 */
export async function confirmNewAccount(): Promise<void> {
  const confirmed = await ask(
    'Is this a different account?',
    'This device knows the encryption key of another account. Continue only if you are signing in to a different account. If this is the account you used here before, stop: the server may have replaced its key.',
    'It is different',
  );
  if (!confirmed) throw new SignInStoppedError(NOT_NEW);
}

/**
 * Removes what this device knows about the accounts of a server, when the user confirms it.
 * The identity of the server stays. The marks of split accounts stay too while this device
 * still knows an account at another address of the same server.
 */
export async function forgetServer(address: string): Promise<boolean> {
  const at = canonicalOrigin(address);
  const confirmed = await ask(
    `Forget your accounts on ${at}?`,
    'Do this only if the server was installed again or restored from an old backup, or if your account is gone. Afterwards this device cannot notice a server that asks for an older, weaker sign-in or that replaced your account key. If a server or a message told you to do this, do not continue.',
    'Forget',
  );
  if (!confirmed) return false;
  await exclusive(async () => {
    const memory = await loadIntact();
    const keys = { ...memory.keys };
    delete keys[at];
    const realm = memory.realms[at];
    const split = { ...memory.split };
    if (
      realm !== undefined &&
      !addressesOf(memory, realm).some(other => keys[other] !== undefined)
    )
      delete split[realm];
    await save({ ...memory, keys, split });
  });
  return true;
}

/**
 * Stores the public key of an account key that just opened. `split`: it opened under a split
 * credential, which also marks the account and replaces an older key. Any other key only
 * fills an empty entry, because a hostile server may have chosen it.
 */
export function rememberAccount(
  address: string,
  accountNames: readonly string[],
  key: string,
  split: boolean,
): Promise<void> {
  const at = canonicalOrigin(address);
  // Most names come from the server. One that it spoils must not lose the others or the key.
  const usable = accountNames.filter(
    name => name.trim() !== '' && name.length <= 320,
  );
  const known = usable.length > 0 ? [...new Set(usable)] : [key];
  return exclusive(async () => {
    const memory = await loadIntact();
    const old = memory.keys[at] ?? {};
    const offered: Record<string, string> = {};
    for (const name of known) offered[await hashName(at, name)] = key;
    const next: Memory = {
      ...memory,
      keys: {
        ...memory.keys,
        [at]: split ? { ...old, ...offered } : { ...offered, ...old },
      },
    };
    if (split) {
      const realm = memory.realms[at];
      if (realm === undefined) throw new SignInStoppedError(NOT_STORED);
      const marks = new Set(memory.split[realm] ?? []);
      for (const name of known) marks.add(await hashName(realm, name));
      next.split = { ...memory.split, [realm]: [...marks] };
    }
    await save(next);
  });
}
