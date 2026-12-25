/**
 * Auth and user profile types.
 * Ported from Desktop desktop/src/renderer/types/auth.ts (decoupled from browser userStore).
 */
import type { ServerTag } from './server';

export type PresenceStatus = 'online' | 'offline' | 'dnd' | 'invisible';

export interface UserProfile {
  id: string;
  username: string;
  email?: string;
  display_name?: string;
  avatar_url?: string;
  banner_url?: string;
  bio?: string;
  color_scheme?: string;
  server_tag?: ServerTag | null;
  status?: PresenceStatus;
  created_at?: string;
}

export type ConnectionMode = 'hosted' | 'hosted-login' | 'self-hosted';

export interface E2EEKeys {
  wrapped_private_key: string;
  key_derivation_salt: string;
  key_version: number;
}

export interface RegisterRequest {
  email: string;
  username: string;
  password: string;
  age_confirmation: boolean;
  wrapped_private_key: string;
  key_derivation_salt: string;
}

export interface LoginRequest {
  email: string;
  password: string;
  remember_me?: boolean;
}

export interface LoginResponse {
  access_token: string;
  expires_in: number;
  remember_me: boolean;
  user: UserProfile;
  e2ee_keys: E2EEKeys;
}
