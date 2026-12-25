/**
 * Server, role, and invite types.
 * Ported from Desktop desktop/src/renderer/types/server.ts.
 */
export interface ServerTag {
  text: string;
  icon: string;
  color: string;
}

export interface Server {
  id: string;
  name: string;
  icon_url?: string;
  banner_url?: string;
  owner_id: string;
  server_tier?: 'groundspeed' | 'mach1' | 'mach2' | 'mach3' | 'selfhost';
  server_tag?: ServerTag | null;
  allow_embedded_content: boolean;
  allow_role_subscription_management?: boolean;
  allow_afterburner?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ServerWithRole extends Server {
  role: 'owner' | 'admin' | 'member';
  member_count: number;
  online_count: number;
  permissions?: string;
}

export interface Role {
  id: string;
  server_id: string;
  name: string;
  color?: string;
  emoji?: string;
  position: number;
  permissions: string;
  is_default: boolean;
  is_managed: boolean;
  display_separately: boolean;
  mentionable: boolean;
  created_at: string;
  updated_at: string;
}

export type RoleViewer =
  | { kind: 'owner' }
  | { kind: 'bounded'; maxRolePosition: number }
  | { kind: 'unknown' };

export type RoleReorderPayload = {
  readonly role_ids: readonly string[];
  readonly __brand: 'RoleReorderPayload';
};

export type ReorderOutcome =
  | { ok: true; reconciled: boolean }
  | { ok: false; kind: 'denied'; reason: string }
  | { ok: false; kind: 'throttled' }
  | { ok: false; kind: 'network' | 'unexpected' };

export type RoleHierarchy = {
  aboveCeiling: Role[];
  band: Role[];
  managed: Role[];
  pinned: Role[];
};

export type ReorderPrecondition =
  | { kind: 'ok' }
  | { kind: 'unknown-viewer' }
  | { kind: 'band-exceeds-ceiling' }
  | { kind: 'managed-gap' }
  | { kind: 'nothing-to-move' };

export interface MemberRoleInfo {
  role_id: string;
  role_name: string;
  role_color?: string;
  role_emoji?: string;
  position: number;
  display_separately?: boolean;
}

export interface CreateServerRequest {
  name: string;
  icon_url?: string;
}

export interface CreateServerResponse {
  server: Server;
  role: string;
}

export interface ListServersResponse {
  servers: ServerWithRole[];
}

export interface ServerInvite {
  id: string;
  server_id: string;
  code: string;
  created_by: string;
  max_uses: number | null;
  use_count: number;
  expires_at: string | null;
  is_revoked: boolean;
  created_at: string;
}

export interface ServerInviteWithCreator extends ServerInvite {
  creator_username: string;
}

export interface CreateInviteRequest {
  max_uses?: number;
  expires_in?: number;
}

export interface JoinServerRequest {
  code: string;
}

export interface JoinServerResponse {
  server: Server;
  role: string;
}

export interface InviteInfoResponse {
  server_id?: string;
  server_name: string;
  server_icon: string | null;
  server_banner: string | null;
  server_tag?: ServerTag | null;
  member_count: number;
  valid: boolean;
}
