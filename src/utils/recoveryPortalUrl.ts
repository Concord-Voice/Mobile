/**
 * Builds the canonical account-recovery portal URL from a configured API base.
 *
 * Uses `parseStrictUri` rather than `new URL(...)` so URI parsing matches the
 * rest of Mobile and behaves identically on Hermes.
 */
import { parseStrictUri } from '../core/ssoCallback';

// eslint-disable-next-line no-control-regex -- intentionally rejects control chars in URLs
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export interface RecoveryPortalUrlOptions {
  allowLoopbackHttp?: boolean;
}

export function buildRecoveryPortalUrl(
  apiBase: string,
  options?: RecoveryPortalUrlOptions,
): string | null {
  if (typeof apiBase !== 'string') return null;
  const trimmed = apiBase.trim();
  if (
    !trimmed ||
    CONTROL_CHAR_RE.test(trimmed) ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#')
  ) {
    return null;
  }

  const parsed = parseStrictUri(trimmed);
  if (!parsed || parsed.hasUserinfo) return null;

  if (parsed.scheme !== 'https' && parsed.scheme !== 'http') {
    return null;
  }

  if (parsed.scheme === 'http') {
    const allowLoopback = options?.allowLoopbackHttp ?? __DEV__;
    if (!allowLoopback || !LOOPBACK_HOSTS.has(parsed.host)) {
      return null;
    }
  }

  const port = parsed.port ? `:${parsed.port}` : '';
  return `${parsed.scheme}://${parsed.host}${port}/recovery/`;
}
