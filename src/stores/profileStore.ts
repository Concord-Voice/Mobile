/**
 * Authenticated current-user profile store (in-memory only).
 * Populated from GET /api/v1/users/me and cleared on sign-out / expiry.
 */
import { create } from 'zustand';
import { parseStrictUri } from '../core/ssoCallback';

export interface CurrentUserProfile {
  id: string;
  email?: string;
  username: string;
  displayName?: string;
  bio?: string;
  avatarUrl?: string;
  headerImageUrl?: string;
  colorScheme?: string;
  emailVerified?: boolean;
  authProvider?: string;
  hasPassword?: boolean;
  pendingEmail?: string | null;
  accountInRecovery?: boolean;
  postRecoveryCooldownUntil?: string | null;
}

export interface ProfileState {
  profile: CurrentUserProfile | null;
  loading: boolean;
  error: string | null;
  setProfile(profile: CurrentUserProfile | null): void;
  setLoading(loading: boolean): void;
  setError(error: string | null): void;
  reset(): void;
}

// eslint-disable-next-line no-control-regex -- intentionally rejects control chars in URLs
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SAFE_RASTER_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const MAX_DATA_URL_LENGTH = 2_000_000;

function resolveServerPath(
  path: string,
  serverOrigin: string | null | undefined,
): string | undefined {
  if (path.startsWith('//') || !serverOrigin) return undefined;
  const base = parseStrictUri(serverOrigin);
  if (!base || base.hasUserinfo || base.scheme !== 'https') return undefined;
  const port = base.port ? `:${base.port}` : '';
  const candidate = `${base.scheme}://${base.host}${port}${path}`;
  const resolved = parseStrictUri(candidate);
  if (
    !resolved ||
    resolved.hasUserinfo ||
    resolved.scheme !== base.scheme ||
    resolved.host !== base.host ||
    resolved.port !== base.port
  ) {
    return undefined;
  }
  return candidate;
}

/**
 * Only allows https:// URLs, same-origin root-relative paths on the configured
 * server origin, or bounded raster base64 data URLs (never SVG). Uses
 * `parseStrictUri` instead of RN's `URL` shim so `@` in paths works safely.
 */
export function sanitizeProfileImageUrl(
  raw: string | null | undefined,
  serverOrigin?: string | null,
): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed) || trimmed.includes('\\')) {
    return undefined;
  }
  if (trimmed.startsWith('data:')) {
    return trimmed.length <= MAX_DATA_URL_LENGTH &&
      SAFE_RASTER_DATA_URL_RE.test(trimmed)
      ? trimmed
      : undefined;
  }
  if (trimmed.startsWith('/')) {
    return resolveServerPath(trimmed, serverOrigin);
  }
  const parsed = parseStrictUri(trimmed);
  if (!parsed || parsed.hasUserinfo || parsed.scheme !== 'https') {
    return undefined;
  }
  return trimmed;
}

export const useProfileStore = create<ProfileState>(set => ({
  profile: null,
  loading: false,
  error: null,

  setProfile(profile) {
    set({ profile, error: null });
  },

  setLoading(loading) {
    set({ loading });
  },

  setError(error) {
    set({ error });
  },

  reset() {
    set({ profile: null, loading: false, error: null });
  },
}));
