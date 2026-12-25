/**
 * Pure-TS SSO / OAuth callback & PKCE validator for Mobile.
 *
 * Uses a strict RFC 3986 authority/URI parser instead of React Native's
 * built-in `URL` (which hardcodes `^https?://` and misparses custom schemes
 * and `@` characters inside paths/queries on Hermes).
 *
 * No URL scheme or universal link is registered in Info.plist or
 * AndroidManifest.xml until server-side mobile redirect URIs and
 * AASA/assetlinks land.
 */

const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const STATE_RE = /^[A-Za-z0-9._~-]{16,256}$/;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*$/;
const MAX_CALLBACK_URL_LEN = 4096;

export interface ExpectedSsoCallback {
  readonly scheme: string;
  readonly host: string;
  readonly path: string;
  readonly state: string;
  readonly expiresAtMs: number;
  readonly port?: string;
}

export type SsoCallbackValidationResult =
  | { readonly ok: true; readonly code: string; readonly state: string }
  | {
      readonly ok: false;
      readonly reason:
        | 'invalid_url'
        | 'scheme_mismatch'
        | 'host_mismatch'
        | 'path_mismatch'
        | 'credentials_forbidden'
        | 'expired'
        | 'missing_state'
        | 'state_mismatch'
        | 'provider_error'
        | 'missing_code';
    };

export interface ParsedUri {
  readonly scheme: string;
  readonly hasUserinfo: boolean;
  readonly host: string;
  readonly port: string;
  readonly path: string;
  readonly search: string;
}

function parseHostPort(
  hostPort: string,
): { host: string; port: string } | null {
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close === -1) return null;
    const host = hostPort.slice(0, close + 1).toLowerCase();
    const port = hostPort[close + 1] === ':' ? hostPort.slice(close + 2) : '';
    if (!host || (port && !/^\d+$/.test(port))) return null;
    return { host, port };
  }
  const colon = hostPort.lastIndexOf(':');
  const host = (colon === -1 ? hostPort : hostPort.slice(0, colon)).toLowerCase();
  const port = colon === -1 ? '' : hostPort.slice(colon + 1);
  if (!host || (port && !/^\d+$/.test(port))) return null;
  return { host, port };
}

export function parseStrictUri(raw: string): ParsedUri | null {
  const sep = raw.indexOf('://');
  if (sep <= 0) return null;
  const scheme = raw.slice(0, sep).toLowerCase();
  if (!SCHEME_RE.test(scheme)) return null;

  const rest = raw.slice(sep + 3);
  const pathIdx = rest.search(/[/?#]/);
  const authority = pathIdx === -1 ? rest : rest.slice(0, pathIdx);
  const afterAuth = pathIdx === -1 ? '' : rest.slice(pathIdx);

  if (!authority) return null;
  const hasUserinfo = authority.includes('@');
  const hostPort = hasUserinfo
    ? authority.slice(authority.lastIndexOf('@') + 1)
    : authority;

  const parsedHost = parseHostPort(hostPort);
  if (!parsedHost) return null;

  const hashIdx = afterAuth.indexOf('#');
  const noHash = hashIdx === -1 ? afterAuth : afterAuth.slice(0, hashIdx);
  const qIdx = noHash.indexOf('?');
  const path = qIdx === -1 ? noHash || '/' : noHash.slice(0, qIdx) || '/';
  const search = qIdx === -1 ? '' : noHash.slice(qIdx + 1);

  return {
    scheme,
    hasUserinfo,
    host: parsedHost.host,
    port: parsedHost.port,
    path,
    search,
  };
}

export function isValidPkceVerifier(verifier: string): boolean {
  return typeof verifier === 'string' && PKCE_VERIFIER_RE.test(verifier);
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    // eslint-disable-next-line no-bitwise -- constant-time accumulator
    diff |= (a.codePointAt(i) ?? 0) ^ (b.codePointAt(i) ?? 0);
  }
  return diff === 0;
}

/** Strict query parser that rejects duplicate keys (RFC 6749 §3.1). */
function parseQueryParams(search: string): Map<string, string> | null {
  const out = new Map<string, string>();
  if (!search) return out;
  for (const part of search.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    const rawVal = eq === -1 ? '' : part.slice(eq + 1);
    const key = decodeURIComponent(rawKey.replaceAll('+', ' '));
    if (out.has(key)) {
      return null;
    }
    out.set(key, decodeURIComponent(rawVal.replaceAll('+', ' ')));
  }
  return out;
}

function validateOrigin(
  parsed: ParsedUri,
  expected: ExpectedSsoCallback,
): SsoCallbackValidationResult | null {
  if (parsed.hasUserinfo) return { ok: false, reason: 'credentials_forbidden' };
  const expectedScheme = expected.scheme.replace(/:$/, '').toLowerCase();
  if (parsed.scheme !== expectedScheme) {
    return { ok: false, reason: 'scheme_mismatch' };
  }
  if (parsed.host !== expected.host.toLowerCase()) {
    return { ok: false, reason: 'host_mismatch' };
  }
  const expectedPort = expected.port ?? '';
  if (parsed.port !== expectedPort) {
    return { ok: false, reason: 'host_mismatch' };
  }
  if (parsed.path !== expected.path) {
    return { ok: false, reason: 'path_mismatch' };
  }
  return null;
}

export function validateSsoCallbackUrl(
  rawUrl: string,
  expected: ExpectedSsoCallback,
  nowMs: number = Date.now(),
): SsoCallbackValidationResult {
  if (
    typeof rawUrl !== 'string' ||
    rawUrl.length === 0 ||
    rawUrl.length > MAX_CALLBACK_URL_LEN
  ) {
    return { ok: false, reason: 'invalid_url' };
  }
  if (nowMs > expected.expiresAtMs) {
    return { ok: false, reason: 'expired' };
  }
  const parsed = parseStrictUri(rawUrl);
  if (!parsed) {
    return { ok: false, reason: 'invalid_url' };
  }
  const originError = validateOrigin(parsed, expected);
  if (originError) return originError;

  let params: Map<string, string> | null;
  try {
    params = parseQueryParams(parsed.search);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (!params) {
    return { ok: false, reason: 'invalid_url' };
  }

  const state = params.get('state');
  if (!state || !STATE_RE.test(state)) {
    return { ok: false, reason: 'missing_state' };
  }
  if (!constantTimeEquals(state, expected.state)) {
    return { ok: false, reason: 'state_mismatch' };
  }
  if (params.has('error')) {
    return { ok: false, reason: 'provider_error' };
  }
  const code = params.get('code');
  if (!code || code.length > 1024) {
    return { ok: false, reason: 'missing_code' };
  }
  return { ok: true, code, state };
}

/**
 * Single-use in-memory tracker for an in-flight SSO flow. Unsolicited callbacks
 * (when no flow is active, after consumption, or after expiry) fail closed.
 */
export class SsoPendingFlow {
  private pending: ExpectedSsoCallback | null = null;

  start(expected: ExpectedSsoCallback): void {
    if (!STATE_RE.test(expected.state)) {
      throw new Error('Invalid SSO state');
    }
    this.pending = { ...expected };
  }

  consume(
    rawUrl: string,
    nowMs: number = Date.now(),
  ): SsoCallbackValidationResult {
    const active = this.pending;
    if (!active) {
      return { ok: false, reason: 'state_mismatch' };
    }
    const result = validateSsoCallbackUrl(rawUrl, active, nowMs);
    if (
      result.ok ||
      result.reason === 'expired' ||
      result.reason === 'provider_error'
    ) {
      this.pending = null;
    }
    return result;
  }

  clear(): void {
    this.pending = null;
  }
}
