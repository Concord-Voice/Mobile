/**
 * Trusted Device Recovery v2 (P-384 ECDH) — pure-TS orchestration over native KeyHandles.
 * Mirrors Desktop deviceRecoveryContract.ts, trustedDeviceRecovery.ts, and deviceRecoveryService.ts.
 * Zero raw private key bytes or session key bytes enter JavaScript.
 */

import {
  decryptDeviceRecoveryApproval,
  deriveDeviceRecoverySession,
  encryptDeviceRecoveryApproval,
  generateDeviceRecoveryKeyPair,
  type KeyHandle,
  releaseKey,
  sha256Base64,
} from '../ConcordCrypto';
import type { ConcordApi } from '../core/ConcordApi';
import { utf8Decode } from '../utils/utf8';

export const RECOVERY_UPDATE_GUIDANCE =
  'Could not authenticate recovery. Update both devices and start a new request.';

const RECOVERY_LIFETIME_MS = 15 * 60_000;
const RECOVERY_CLOCK_SKEW_MS = 2 * 60_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CANONICAL_BASE64_RE =
  /^(?=.)(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const CONTEXT_FIELDS = [
  'request_id',
  'protocol_version',
  'server_origin',
  'account_binding',
  'expires_at',
  'requester_nonce',
  'requester_public_key',
  'recovery_token_jti_hash',
] as const;

const OFFER_FIELDS = [
  'responder_public_key',
  'responder_nonce',
  'transcript_hash',
] as const;

export interface DeviceRecoveryContext {
  request_id: string;
  protocol_version: 2;
  server_origin: string;
  account_binding: string;
  expires_at: number;
  requester_nonce: string;
  requester_public_key: string;
  recovery_token_jti_hash: string;
}

export interface DeviceRecoveryOffer {
  responder_public_key: string;
  responder_nonce: string;
  transcript_hash: string;
}

export type DeviceRecoveryRequest =
  | (DeviceRecoveryContext & { status: 'pending' })
  | (DeviceRecoveryContext & DeviceRecoveryOffer & { status: 'offered' })
  | (DeviceRecoveryContext &
      DeviceRecoveryOffer & { status: 'approved'; encrypted_payload: string })
  | {
      request_id: string;
      protocol_version: 2;
      status: 'rejected' | 'expired' | 'complete';
      expires_at: number;
    };

export type ReviewableDeviceRecoveryRequest = Extract<
  DeviceRecoveryRequest,
  { status: 'pending' | 'offered' }
>;

export interface DeviceRecoveryView {
  status:
    | 'creating'
    | 'pending'
    | 'offered'
    | 'approved-locked'
    | 'completing'
    | 'complete'
    | 'submitted'
    | 'rejected'
    | 'error';
  fingerprint: string;
  confirmed: boolean;
  error: string;
  retryAt: number;
}

export class DeviceRecoveryError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
    readonly retryAfterMs = 3000,
    readonly status = 0,
  ) {
    super(message);
    this.name = 'DeviceRecoveryError';
  }
}

export function canonicalUUID(value: string): string {
  if (!UUID_RE.test(value)) throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  return value.toLowerCase();
}

function base64DecodedLength(value: string): number {
  if (!CANONICAL_BASE64_RE.test(value)) return -1;
  const pad = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return (value.length / 4) * 3 - pad;
}

export function validateCanonicalBase64Length(value: string, expectedBytes: number): void {
  if (base64DecodedLength(value) !== expectedBytes) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
}

function validateX963PublicKeyBase64(value: string): void {
  validateCanonicalBase64Length(value, 97);
  // 97-byte uncompressed P-384 starts with 0x04 -> base64 always starts with 'B'.
  if (!value.startsWith('B')) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
}

export function validateRecoveryOrigin(origin: string): void {
  const match = /^(https?):\/\/([A-Za-z0-9.-]+)(?::(\d+))?$/.exec(origin);
  if (!match || origin.length > 512) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  const [, scheme, host, portStr] = match;
  if (scheme === 'http' && host !== 'localhost' && host !== '127.0.0.1') {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  if (portStr !== undefined) {
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
    }
  }
}

export function validateRecoveryContext(context: DeviceRecoveryContext): void {
  if (
    context.protocol_version !== 2 ||
    canonicalUUID(context.request_id) !== context.request_id ||
    !Number.isSafeInteger(context.expires_at) ||
    context.expires_at <= 0
  ) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  validateRecoveryOrigin(context.server_origin);
  validateCanonicalBase64Length(context.account_binding, 32);
  validateCanonicalBase64Length(context.requester_nonce, 32);
  validateCanonicalBase64Length(context.recovery_token_jti_hash, 32);
  validateX963PublicKeyBase64(context.requester_public_key);
}

/** Exact 13-element canonical JSON transcript matching Desktop and trusted-recovery-v2-vectors.json. */
export function canonicalRecoveryTranscript(
  context: DeviceRecoveryContext,
  offer: Pick<DeviceRecoveryOffer, 'responder_public_key' | 'responder_nonce'>,
): string {
  validateRecoveryContext(context);
  validateCanonicalBase64Length(offer.responder_nonce, 32);
  validateX963PublicKeyBase64(offer.responder_public_key);
  return JSON.stringify([
    'concord-trusted-device-recovery',
    2,
    context.server_origin,
    context.request_id,
    context.account_binding,
    context.expires_at,
    context.requester_nonce,
    offer.responder_nonce,
    context.recovery_token_jti_hash,
    'requester',
    context.requester_public_key,
    'responder',
    offer.responder_public_key,
  ]);
}

export function validateRecoveryPayload(payload: string): void {
  if (payload.length > 10924) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  const len = base64DecodedLength(payload);
  if (len < 30 || len > 8192) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
}

export function deriveRecoveryAccountBinding(userId: string): Promise<string> {
  return sha256Base64(
    `concord-trusted-device-recovery/account/v2\0${canonicalUUID(userId)}`,
  );
}

function decodeBase64UrlUtf8(segment: string): string {
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const normalized = segment.replaceAll('-', '+').replaceAll('_', '/');
  let buffer = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const ch of normalized) {
    if (ch === '=') break;
    const idx = alphabet.indexOf(ch);
    if (idx < 0) throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
    buffer = buffer * 64 + idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      const divisor = Math.pow(2, bits);
      bytes.push(Math.floor(buffer / divisor) % 256);
      buffer %= divisor;
    }
  }
  return utf8Decode(new Uint8Array(bytes));
}

export async function captureRecoveryTokenContext(token: string): Promise<{
  userId: string;
  accountBinding: string;
  jtiHash: string;
  expiresAt: number;
}> {
  const parts = token.split('.');
  if (token.length > 4096 || parts.length !== 3) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  let fields: Record<string, unknown>;
  try {
    const parsed = JSON.parse(decodeBase64UrlUtf8(parts[1])) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
    }
    fields = parsed as Record<string, unknown>;
  } catch {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  if (
    typeof fields.user_id !== 'string' ||
    typeof fields.jti !== 'string' ||
    fields.jti.length === 0 ||
    typeof fields.exp !== 'number' ||
    !Number.isSafeInteger(fields.exp) ||
    fields.exp * 1000 <= Date.now()
  ) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  const userId = canonicalUUID(fields.user_id);
  const [accountBinding, jtiHash] = await Promise.all([
    deriveRecoveryAccountBinding(userId),
    sha256Base64(fields.jti),
  ]);
  return { userId, accountBinding, jtiHash, expiresAt: fields.exp * 1000 };
}

function exactObject(
  value: unknown,
  fields: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  const obj = value as Record<string, unknown>;
  if (
    Object.keys(obj).length !== fields.length ||
    fields.some(k => !Object.prototype.hasOwnProperty.call(obj, k))
  ) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  return obj;
}

export function validateDeviceRecoveryRequest(
  value: unknown,
): DeviceRecoveryRequest {
  const status = (value as Record<string, unknown> | null)?.status;
  if (status === 'rejected' || status === 'expired' || status === 'complete') {
    const obj = exactObject(value, [
      'request_id',
      'protocol_version',
      'status',
      'expires_at',
    ]);
    if (
      obj.protocol_version !== 2 ||
      typeof obj.request_id !== 'string' ||
      canonicalUUID(obj.request_id) !== obj.request_id ||
      typeof obj.expires_at !== 'number' ||
      !Number.isSafeInteger(obj.expires_at) ||
      obj.expires_at <= 0
    ) {
      throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
    }
    return Object.freeze(obj) as DeviceRecoveryRequest;
  }
  if (status !== 'pending' && status !== 'offered' && status !== 'approved') {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  const fields = [
    ...CONTEXT_FIELDS,
    'status',
    ...(status === 'pending' ? [] : OFFER_FIELDS),
    ...(status === 'approved' ? ['encrypted_payload'] : []),
  ];
  const obj = exactObject(value, fields);
  validateRecoveryContext(obj as unknown as DeviceRecoveryContext);
  if (status !== 'pending') {
    validateCanonicalBase64Length(String(obj.responder_nonce), 32);
    validateCanonicalBase64Length(String(obj.transcript_hash), 32);
    validateX963PublicKeyBase64(String(obj.responder_public_key));
  }
  if (status === 'approved') {
    if (typeof obj.encrypted_payload !== 'string') {
      throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
    }
    validateRecoveryPayload(obj.encrypted_payload);
  }
  return Object.freeze(obj) as unknown as DeviceRecoveryRequest;
}

function sameContext(a: DeviceRecoveryContext, b: DeviceRecoveryContext): boolean {
  return CONTEXT_FIELDS.every(k => a[k] === b[k]);
}

function sameOffer(a: DeviceRecoveryOffer, b: DeviceRecoveryOffer): boolean {
  return OFFER_FIELDS.every(k => a[k] === b[k]);
}

function releaseQuietly(handle: KeyHandle | null): void {
  if (handle) releaseKey(handle).catch(() => {});
}

export async function listDeviceRecoveryRequests(
  api: ConcordApi,
  userId: string,
): Promise<ReviewableDeviceRecoveryRequest[]> {
  const binding = await deriveRecoveryAccountBinding(userId);
  const res = await api.e2eeRawRequest('GET', '/mfa/recovery-requests');
  if (!res.ok) {
    throw new DeviceRecoveryError(
      'Recovery requests could not be refreshed.',
      res.status === 429 || res.status >= 500,
    );
  }
  const body = exactObject(res.data, ['requests']);
  if (!Array.isArray(body.requests)) {
    throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
  }
  const maxExpiry = Date.now() + RECOVERY_LIFETIME_MS + RECOVERY_CLOCK_SKEW_MS;
  const seen = new Set<string>();
  const out: ReviewableDeviceRecoveryRequest[] = [];
  for (const item of body.requests) {
    const req = validateDeviceRecoveryRequest(item);
    if (
      (req.status !== 'pending' && req.status !== 'offered') ||
      req.expires_at <= Date.now() ||
      req.expires_at > maxExpiry ||
      req.account_binding !== binding ||
      req.server_origin !== api.apiOrigin ||
      seen.has(req.request_id)
    ) {
      throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
    }
    seen.add(req.request_id);
    out.push(req);
  }
  return out;
}

export class RequesterDeviceRecoveryAttempt {
  private p384Handle: KeyHandle | null = null;
  private sessionKeyHandle: KeyHandle | null = null;
  private recoveredHandle: KeyHandle | null = null;
  private context: DeviceRecoveryContext | null = null;
  private offer: DeviceRecoveryOffer | null = null;
  private transcriptHash = '';
  private fingerprint = '';
  private ciphertext = '';
  private confirmedDigest = '';
  private polling = false;
  private alive = true;
  private view: DeviceRecoveryView = {
    status: 'creating',
    fingerprint: '',
    confirmed: false,
    error: '',
    retryAt: 0,
  };

  constructor(
    private readonly api: ConcordApi,
    private readonly token: string,
    private readonly onView: (view: DeviceRecoveryView) => void,
  ) {}

  private publish(patch: Partial<DeviceRecoveryView>): void {
    if (!this.alive) return;
    this.view = { ...this.view, ...patch };
    this.onView(this.view);
  }

  private fail(error: unknown): void {
    if (!this.alive) return;
    const message =
      error instanceof DeviceRecoveryError
        ? error.message
        : RECOVERY_UPDATE_GUIDANCE;
    this.dispose();
    this.view = {
      status: 'error',
      fingerprint: '',
      confirmed: false,
      error: message,
      retryAt: 0,
    };
    this.onView(this.view);
  }

  async start(): Promise<void> {
    try {
      const tokenCtx = await captureRecoveryTokenContext(this.token);
      const pair = await generateDeviceRecoveryKeyPair();
      if (!this.alive) {
        releaseQuietly(pair.privateKeyHandle);
        return;
      }
      this.p384Handle = pair.privateKeyHandle;
      const body = {
        protocol_version: 2,
        recovery_token: this.token,
        server_origin: this.api.apiOrigin,
        account_binding: tokenCtx.accountBinding,
        requester_nonce: pair.nonceBase64,
        requester_public_key: pair.publicKeyBase64,
      };
      const res = await this.api.e2eeRawRequest(
        'POST',
        '/auth/recovery/device-request',
        body,
        { extraHeaders: { Authorization: `Bearer ${this.token}` } },
      );
      if (!res.ok) {
        throw new DeviceRecoveryError(
          'Recovery request could not be created. Start a new request.',
        );
      }
      const created = validateDeviceRecoveryRequest(res.data);
      const maxExpiry = Math.min(
        tokenCtx.expiresAt,
        Date.now() + RECOVERY_LIFETIME_MS + RECOVERY_CLOCK_SKEW_MS,
      );
      if (
        created.status !== 'pending' ||
        created.server_origin !== body.server_origin ||
        created.account_binding !== body.account_binding ||
        created.requester_nonce !== body.requester_nonce ||
        created.requester_public_key !== body.requester_public_key ||
        created.recovery_token_jti_hash !== tokenCtx.jtiHash ||
        created.expires_at <= Date.now() ||
        created.expires_at > maxExpiry
      ) {
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      this.context = created;
      this.publish({ status: 'pending' });
    } catch (error) {
      this.fail(error);
    }
  }

  async poll(): Promise<void> {
    if (!this.alive || !this.context || this.polling || this.view.status === 'complete') {
      return;
    }
    this.polling = true;
    try {
      const res = await this.api.e2eeRawRequest(
        'GET',
        `/auth/recovery/device-request/${this.context.request_id}`,
        undefined,
        { extraHeaders: { Authorization: `Bearer ${this.token}` } },
      );
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) {
          this.publish({ error: 'Waiting to retry recovery check…' });
          return;
        }
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      const req = validateDeviceRecoveryRequest(res.data);
      if (
        req.request_id !== this.context.request_id ||
        req.expires_at !== this.context.expires_at
      ) {
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      if (req.expires_at <= Date.now()) {
        throw new DeviceRecoveryError(
          'Recovery request expired. Start a new request.',
        );
      }
      if (req.status === 'rejected' || req.status === 'expired') {
        throw new DeviceRecoveryError(
          req.status === 'rejected'
            ? 'Recovery request was rejected by the trusted device.'
            : 'Recovery request expired. Start a new request.',
        );
      }
      if (req.status === 'complete') {
        if (!this.recoveredHandle) throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
        this.publish({ status: 'complete', error: '' });
        return;
      }
      if (
        req.status !== 'pending' &&
        req.status !== 'offered' &&
        req.status !== 'approved'
      ) {
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      if (!sameContext(this.context, req)) {
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      if (req.status === 'pending') return;

      if (this.offer && !sameOffer(this.offer, req)) {
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      if (!this.offer) {
        if (!this.p384Handle) throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
        const transcript = canonicalRecoveryTranscript(this.context, req);
        const derived = await deriveDeviceRecoverySession(
          this.p384Handle,
          req.responder_public_key,
          transcript,
        );
        if (!this.alive || this.offer) {
          releaseQuietly(derived.sessionKeyHandle);
          return;
        }
        if (derived.transcriptHashBase64 !== req.transcript_hash) {
          releaseQuietly(derived.sessionKeyHandle);
          throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
        }
        this.offer = {
          responder_public_key: req.responder_public_key,
          responder_nonce: req.responder_nonce,
          transcript_hash: req.transcript_hash,
        };
        this.sessionKeyHandle = derived.sessionKeyHandle;
        this.transcriptHash = derived.transcriptHashBase64;
        this.fingerprint = derived.fingerprint;
      }
      if (req.status === 'approved') {
        if (this.ciphertext && this.ciphertext !== req.encrypted_payload) {
          throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
        }
        this.ciphertext = req.encrypted_payload;
      }
      this.publish({
        status: req.status === 'approved' ? 'approved-locked' : 'offered',
        fingerprint: this.fingerprint,
        error: '',
      });
      if (this.confirmedDigest && this.ciphertext) {
        await this.completeApproval();
      }
    } catch (error) {
      this.fail(error);
    } finally {
      this.polling = false;
    }
  }

  async confirmMatch(): Promise<void> {
    if (!this.alive || !this.transcriptHash) return;
    this.confirmedDigest = this.transcriptHash;
    this.publish({ confirmed: true, error: '' });
    if (this.ciphertext) {
      await this.completeApproval();
    }
  }

  private async completeApproval(): Promise<void> {
    if (!this.alive || !this.context || !this.sessionKeyHandle || !this.ciphertext) {
      return;
    }
    try {
      this.publish({ status: 'completing' });
      const sessionHandle = this.sessionKeyHandle;
      this.sessionKeyHandle = null;
      let decrypted: { privateKeyHandle: KeyHandle; publicKeySpkiBase64: string };
      try {
        decrypted = await decryptDeviceRecoveryApproval(
          sessionHandle,
          this.ciphertext,
          this.transcriptHash,
        );
      } finally {
        releaseQuietly(sessionHandle);
      }
      if (!this.alive) {
        releaseQuietly(decrypted.privateKeyHandle);
        return;
      }
      this.recoveredHandle = decrypted.privateKeyHandle;
      const res = await this.api.e2eeRawRequest(
        'POST',
        `/auth/recovery/device-request/${this.context.request_id}/complete`,
        { protocol_version: 2, transcript_hash: this.transcriptHash },
        { extraHeaders: { Authorization: `Bearer ${this.token}` } },
      );
      if (!res.ok) {
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      this.publish({ status: 'complete', error: '' });
    } catch (error) {
      this.fail(error);
    }
  }

  /** Transfers ownership of the recovered native RSA private key handle to the caller. */
  takeRecoveredKeyHandle(): KeyHandle | null {
    const handle = this.recoveredHandle;
    this.recoveredHandle = null;
    return handle;
  }

  dispose(): void {
    this.alive = false;
    releaseQuietly(this.p384Handle);
    releaseQuietly(this.sessionKeyHandle);
    releaseQuietly(this.recoveredHandle);
    this.p384Handle = null;
    this.sessionKeyHandle = null;
    this.recoveredHandle = null;
  }
}

export class ResponderDeviceRecoveryAttempt {
  private p384Handle: KeyHandle | null = null;
  private sessionKeyHandle: KeyHandle | null = null;
  private transcriptHash = '';
  private confirmed = false;
  private alive = true;
  private view: DeviceRecoveryView = {
    status: 'creating',
    fingerprint: '',
    confirmed: false,
    error: '',
    retryAt: 0,
  };

  constructor(
    private readonly api: ConcordApi,
    private readonly request: ReviewableDeviceRecoveryRequest,
    private readonly identityHandle: KeyHandle,
    private readonly onView: (view: DeviceRecoveryView) => void,
  ) {}

  private publish(patch: Partial<DeviceRecoveryView>): void {
    if (!this.alive) return;
    this.view = { ...this.view, ...patch };
    this.onView(this.view);
  }

  private fail(error: unknown): void {
    if (!this.alive) return;
    const message =
      error instanceof DeviceRecoveryError
        ? error.message
        : RECOVERY_UPDATE_GUIDANCE;
    this.dispose();
    this.view = {
      status: 'error',
      fingerprint: '',
      confirmed: false,
      error: message,
      retryAt: 0,
    };
    this.onView(this.view);
  }

  async start(): Promise<void> {
    try {
      if (this.request.status !== 'pending') {
        throw new DeviceRecoveryError(
          'This request was already offered. Reject it and start a new request on the recovering device.',
        );
      }
      if (this.request.server_origin !== this.api.apiOrigin) {
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      if (this.request.expires_at <= Date.now()) {
        throw new DeviceRecoveryError(
          'Recovery request expired. Start a new request.',
        );
      }
      const pair = await generateDeviceRecoveryKeyPair();
      if (!this.alive) {
        releaseQuietly(pair.privateKeyHandle);
        return;
      }
      this.p384Handle = pair.privateKeyHandle;
      const transcript = canonicalRecoveryTranscript(this.request, {
        responder_public_key: pair.publicKeyBase64,
        responder_nonce: pair.nonceBase64,
      });
      const derived = await deriveDeviceRecoverySession(
        pair.privateKeyHandle,
        this.request.requester_public_key,
        transcript,
      );
      if (!this.alive) {
        releaseQuietly(derived.sessionKeyHandle);
        return;
      }
      this.sessionKeyHandle = derived.sessionKeyHandle;
      this.transcriptHash = derived.transcriptHashBase64;
      const res = await this.api.e2eeRawRequest(
        'POST',
        `/mfa/recovery-requests/${encodeURIComponent(this.request.request_id)}/respond`,
        {
          action: 'offer',
          protocol_version: 2,
          responder_public_key: pair.publicKeyBase64,
          responder_nonce: pair.nonceBase64,
          transcript_hash: derived.transcriptHashBase64,
        },
      );
      if (!res.ok) {
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      this.publish({
        status: 'offered',
        fingerprint: derived.fingerprint,
        error: '',
      });
    } catch (error) {
      this.fail(error);
    }
  }

  confirmMatch(): void {
    if (!this.alive || this.view.status !== 'offered') return;
    this.confirmed = true;
    this.publish({ confirmed: true, error: '' });
  }

  async approve(): Promise<void> {
    if (!this.alive || !this.confirmed || !this.sessionKeyHandle) {
      throw new DeviceRecoveryError('Confirm the fingerprint match before approving.');
    }
    if (this.request.expires_at <= Date.now()) {
      this.fail(new DeviceRecoveryError('Recovery request expired. Start a new request.'));
      return;
    }
    try {
      const sessionHandle = this.sessionKeyHandle;
      this.sessionKeyHandle = null;
      let payload: string;
      try {
        payload = await encryptDeviceRecoveryApproval(
          sessionHandle,
          this.identityHandle,
          this.transcriptHash,
        );
      } finally {
        releaseQuietly(sessionHandle);
      }
      if (!this.alive) return;
      const res = await this.api.e2eeRawRequest(
        'POST',
        `/mfa/recovery-requests/${encodeURIComponent(this.request.request_id)}/respond`,
        {
          action: 'approve',
          protocol_version: 2,
          transcript_hash: this.transcriptHash,
          encrypted_payload: payload,
        },
      );
      if (!res.ok) {
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      this.publish({ status: 'submitted', error: '' });
    } catch (error) {
      this.fail(error);
    }
  }

  async reject(): Promise<void> {
    if (!this.alive) return;
    try {
      const res = await this.api.e2eeRawRequest(
        'POST',
        `/mfa/recovery-requests/${encodeURIComponent(this.request.request_id)}/respond`,
        { action: 'reject', protocol_version: 2 },
      );
      if (!res.ok) {
        throw new DeviceRecoveryError(RECOVERY_UPDATE_GUIDANCE);
      }
      this.dispose();
      this.view = {
        status: 'rejected',
        fingerprint: '',
        confirmed: false,
        error: '',
        retryAt: 0,
      };
      this.onView(this.view);
    } catch (error) {
      this.fail(error);
    }
  }

  dispose(): void {
    this.alive = false;
    releaseQuietly(this.p384Handle);
    releaseQuietly(this.sessionKeyHandle);
    this.p384Handle = null;
    this.sessionKeyHandle = null;
  }
}
