/**
 * Authenticated current-user profile store (in-memory only).
 * Populated from GET /api/v1/users/me and cleared on sign-out / expiry.
 */
import { create } from 'zustand';
import { parseStrictUri } from '../core/ssoCallback';

export interface CurrentUserProfile {
  id: string;
  email: string;
  username: string;
  displayName?: string;
  bio?: string;
  avatarUrl?: string;
  headerImageUrl?: string;
  colorScheme?: string;
  emailVerified: boolean;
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

/**
 * Only allows https:// URLs or same-origin root-relative paths on the
 * configured server origin. Uses `parseStrictUri` instead of RN's `URL`
 * shim so `@` in paths (e.g. `/@alice/avatar.png`) works safely on Hermes.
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
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || !serverOrigin) return undefined;
    const base = parseStrictUri(serverOrigin);
    if (!base || base.hasUserinfo || base.scheme !== 'https') {
      return undefined;
    }
    const baseOrigin = base.port
      ? `${base.scheme}://${base.host}:${base.port}`
      : `${base.scheme}://${base.host}`;
    const candidate = `${baseOrigin}${trimmed}`;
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
