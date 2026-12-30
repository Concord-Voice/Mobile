/** The part of a server that password sign-in talks to, for one account (see splitCrypto.ts). */
import { ApiError, type LoginKeys } from '../../core/ConcordApi';
import {
  authOf,
  descriptorOf,
  legacyPreferencesSecret,
  legacyProof,
  legacyWrapSecret,
  randomBytes,
  sealed,
  splitWrapSecret,
  spkiOf,
  upgradeProof,
} from './splitCrypto';

export const REALM = '0b9f6d0e-5f5c-4a35-9d0c-3f1f4a6f2b11';
const DOCUMENTS = [
  'preferences',
  'saved_gifs',
  'friend_organization',
  'link_preview_policy',
  'presence_overrides',
] as const;
const base64 = (count: number) => randomBytes(count).toString('base64');

export class SplitServer {
  realm = REALM;
  readonly origin: string = 'https://c.test';
  readonly userId = 'user-1';
  readonly name: string;
  readonly password: string;
  readonly accountKey = 'the account key'; // pragma: allowlist secret
  readonly loginSalt = base64(16);
  readonly wrapSalt = base64(16);
  readonly subject = base64(32);
  nonce = '';
  mfa = false;
  split: { descriptor: string; auth: string; wrapped: string } | null = null;
  /** What the split credential of a legacy account would be; it changes with each call. */
  offered = '';
  documents: Record<string, { version: string; encrypted_data: string }> = {};
  readonly requests: { path: string; body: Record<string, unknown> }[] = [];
  private ticket = '';
  private readonly secret = 'upgrade secret'; // pragma: allowlist secret

  constructor(name = 'm@x.test', password = 'pw', split = false) { // pragma: allowlist secret
    this.name = name;
    this.password = password;
    this.offered = descriptorOf(this.realm, 1, this.subject);
    const key = legacyPreferencesSecret(password, this.wrapSalt);
    for (const document of DOCUMENTS)
      this.documents[document] = {
        version: '3',
        encrypted_data: sealed.seal(key, `my ${document}`),
      };
    if (split) this.moveTo(descriptorOf(this.realm, 1));
  }

  /** As after an upgrade on another device. */
  moveTo(descriptor: string): void {
    this.split = {
      descriptor,
      auth: authOf(this.password, descriptor),
      wrapped: sealed.seal(
        splitWrapSecret(this.password, descriptor),
        this.accountKey,
      ),
    };
  }

  get keys(): LoginKeys {
    if (!this.split) throw new Error('The account is not split.');
    return {
      wrappedPrivateKey: this.split.wrapped,
      keyDerivationSalt: (JSON.parse(this.split.descriptor) as string[])[4],
      keyDerivationAlg: 'split-auth-wrap-v1',
      names: [this.userId, this.name, 'mark'],
    };
  }

  credentialSettings = jest.fn(
    async (name: Record<string, string>): Promise<unknown> => {
      this.requests.push({ path: 'settings', body: name });
      this.nonce = base64(32);
      return {
        credential_descriptor: this.split?.descriptor ?? this.offered,
        legacy_salt: this.loginSalt,
        legacy_kdf: {
          alg: 'argon2id',
          memory_kib: 65536,
          iterations: 3,
          parallelism: 4,
        },
        nonce: this.nonce,
      };
    },
  );

  private accept(body: Record<string, unknown>): boolean {
    if ((body.email ?? body.identifier) !== this.name) return false;
    if (body.nonce !== this.nonce) return false;
    if (this.split) return body.auth === this.split.auth;
    const proof = legacyProof(
      this.password,
      this.loginSalt,
      this.name,
      this.nonce,
      this.realm,
      this.subject,
    );
    return body.legacy_proof === proof;
  }

  offer = (): Record<string, unknown> => {
    this.ticket = base64(32);
    return {
      ticket: this.ticket,
      challenge: sealed.seal(this.accountKey + this.ticket, this.secret),
      account_id: this.userId,
      public_key: spkiOf(this.accountKey),
      wrapped_private_key: sealed.seal(
        legacyWrapSecret(this.password, this.wrapSalt),
        this.accountKey,
      ),
      key_derivation_salt: this.wrapSalt,
      key_derivation_alg: 'argon2id',
      credential_realm: this.realm,
      next_generation: 1,
      ...this.documents,
    };
  };

  private answer() {
    return this.split
      ? { kind: 'signed_in' as const, keys: this.keys }
      : { kind: 'upgrade' as const, offer: this.offer() };
  }

  login = jest.fn(async (body: Record<string, unknown>): Promise<unknown> => {
    this.requests.push({ path: 'login', body });
    const good = this.accept(body);
    this.nonce = '';
    if (!good) throw new ApiError(401, 'invalid_credentials');
    return this.mfa
      ? { kind: 'mfa', challengeToken: 'chal', methods: ['totp', 'email'] }
      : this.answer();
  });

  verifyMfa = jest.fn(
    async (_token: string, _method: string, code: string): Promise<unknown> => {
      if (code !== '123456') throw new ApiError(401, 'invalid_code');
      return this.answer();
    },
  );

  submitCredentialUpgrade = jest.fn(
    async (
      body: Record<string, any>,
    ): Promise<{ status: number; ok: boolean; data: unknown }> => {
      this.requests.push({ path: 'upgrade', body });
      const fields = [
        body.account_id,
        body.credential_descriptor,
        body.auth,
        body.wrapped_private_key,
        ...DOCUMENTS.flatMap(name => [
          body[name].expected_version,
          body[name].encrypted_data,
        ]),
      ];
      if (
        body.ticket !== this.ticket ||
        body.upgrade_proof !== upgradeProof(this.secret, this.ticket, fields)
      )
        return { status: 401, ok: false, data: { code: 'upgrade_refused' } };
      this.split = {
        descriptor: body.credential_descriptor,
        auth: body.auth,
        wrapped: body.wrapped_private_key,
      };
      for (const name of DOCUMENTS)
        this.documents[name] = {
          version: '4',
          encrypted_data: body[name].encrypted_data,
        };
      return { status: 200, ok: true, data: { status: 'completed' } };
    },
  );

  /** What a verified recovery says about the account. */
  get recovered() {
    const generation = this.split
      ? Number((JSON.parse(this.split.descriptor) as unknown[])[3])
      : 0;
    return {
      credential: {
        protocol: this.split ? 'split-auth-wrap-v1' : 'legacy',
        ...(this.split && { descriptor: this.split.descriptor }),
        realm: this.realm,
        next_generation: generation + 1,
        account_key_generation: 7,
      },
      publicKey: spkiOf(this.accountKey),
    };
  }

  /** As after a sign-up or a recovery that sent `body`. */
  adopt(body: Record<string, any>): void {
    this.split = {
      descriptor: body.credential_descriptor,
      auth: body.new_password ?? body.auth,
      wrapped: body.wrapped_private_key,
    };
  }

  /** What `ConcordApi` has beside the methods above. */
  api<T extends object>(overrides: T = {} as T) {
    const wsReconnect = {
      active: true,
      assertCanOpen: jest.fn(),
      recordOverload: jest.fn(),
      retire: jest.fn(function (this: { active: boolean }) {
        this.active = false;
      }),
    };
    const api = {
      apiOrigin: this.origin,
      userId: this.userId,
      wsReconnect,
      onExpired: null as (() => void) | null,
      onRotated: null as (() => void) | null,
      tokens: {
        refreshToken: 'rt-1',
        sessionId: 'sess-1',
        userId: this.userId,
      },
      saved: jest.fn((): unknown => api.tokens),
      resume: jest.fn(async () => {}),
      logout: jest.fn(async () => {}),
      sendMfaEmail: jest.fn(async () => {}),
      getMe: jest.fn(async () => ({
        id: this.userId,
        email: this.name,
        username: 'mark',
      })),
      credentialSettings: this.credentialSettings,
      login: this.login,
      verifyMfa: this.verifyMfa,
      submitCredentialUpgrade: this.submitCredentialUpgrade,
      ...overrides,
    };
    return api;
  }
}

/** An account that has a split credential. */
export const splitAccount = (name?: string, password?: string): SplitServer =>
  new SplitServer(name, password, true);
