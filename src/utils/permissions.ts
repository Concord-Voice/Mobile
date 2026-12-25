/* eslint-disable no-bitwise -- RBAC permission bitfield constants and operations */
/**
 * Permission bitfield constants and utilities.
 * Must stay in sync with services/control-plane/internal/rbac/types.go
 */

// Administrative permissions
export const MANAGE_SERVER = 1n << 0n;
export const MANAGE_ROLES = 1n << 1n;
export const MANAGE_ROLES_ASSIGN = 1n << 2n;
export const MANAGE_CHANNELS = 1n << 3n;
export const MANAGE_CRYPTO_ROTATION = 1n << 4n;
export const VIEW_AUDIT_LOG = 1n << 5n;

// Member management permissions
export const INVITE = 1n << 6n;
export const KICK = 1n << 7n;
export const BAN = 1n << 8n;

// Channel permissions (overridable per-channel via SBAC)
export const VIEW_TEXT_CHANNELS = 1n << 10n;
export const VIEW_VOICE_CHANNELS = 1n << 9n;
export const SEND_MESSAGES = 1n << 11n;
export const READ_MESSAGE_HISTORY = 1n << 12n;
export const MANAGE_OWN_MESSAGES = 1n << 13n;
export const MANAGE_ALL_MESSAGES = 1n << 14n;
export const PIN_MESSAGES = 1n << 15n;

// Voice permissions
export const JOIN_VOICE = 1n << 16n;
export const SPEAK = 1n << 17n;
export const MUTE_MEMBERS = 1n << 18n;
export const DEAFEN_MEMBERS = 1n << 19n;
export const MOVE_MEMBERS = 1n << 20n;
export const SCREEN_SHARE = 1n << 21n;
export const VIDEO = 1n << 28n;
export const TIMEOUT_MEMBERS = 1n << 29n;

// "Any rank" reach for three voice controls (Security#71). Without one, the
// control reaches members of equal or lower rank only. Voice-only. Only the
// Owner or an Administrator sets or clears one, and it has effect only while its
// parent is set; changing the parent never changes it.
export const MUTE_MEMBERS_ANY_RANK = 1n << 33n;
export const DEAFEN_MEMBERS_ANY_RANK = 1n << 34n;
export const MOVE_MEMBERS_ANY_RANK = 1n << 35n;
export const ANY_RANK_PERMISSIONS =
  MUTE_MEMBERS_ANY_RANK | DEAFEN_MEMBERS_ANY_RANK | MOVE_MEMBERS_ANY_RANK;

// Content permissions
export const ATTACH_FILES = 1n << 22n;
export const USE_EXTERNAL_EMOJI = 1n << 23n;

// Mention permissions
export const MENTION_EVERYONE = 1n << 24n;
export const MENTION_ROLES = 1n << 26n;
export const MENTION_USERS = 1n << 27n;

// Integration permissions
export const MANAGE_DEV_RESOURCES = 1n << 25n;

// Channel and category permission overrides, per channel or server-wide (SH#452)
export const MANAGE_CHANNEL_PERMISSIONS = 1n << 30n;

// Server subscription management (bit 36)
export const MANAGE_SUBSCRIPTION = 1n << 36n;

// Afterburner crowd-funded boost pool initiation/cancellation (bit 37)
export const INITIATE_AFTERBURNER_BOOST = 1n << 37n;

// Administrator (superuser) - grants all permissions
export const ADMINISTRATOR = 1n << 62n;

// Permission sets (match backend presets)
export const BASE_PERMISSIONS =
  VIEW_TEXT_CHANNELS |
  VIEW_VOICE_CHANNELS |
  SEND_MESSAGES |
  READ_MESSAGE_HISTORY |
  MANAGE_OWN_MESSAGES |
  PIN_MESSAGES |
  JOIN_VOICE |
  SPEAK |
  SCREEN_SHARE |
  ATTACH_FILES |
  USE_EXTERNAL_EMOJI |
  MENTION_ROLES |
  MENTION_USERS |
  VIDEO;

export const MODERATOR_PERMISSIONS =
  BASE_PERMISSIONS |
  MANAGE_ALL_MESSAGES |
  KICK |
  MUTE_MEMBERS |
  DEAFEN_MEMBERS |
  MOVE_MEMBERS |
  TIMEOUT_MEMBERS;

export const ADMIN_PERMISSIONS =
  MODERATOR_PERMISSIONS |
  MANAGE_CHANNELS |
  MANAGE_ROLES |
  MANAGE_ROLES_ASSIGN |
  INVITE |
  BAN |
  VIEW_AUDIT_LOG |
  MANAGE_DEV_RESOURCES;

// Convenience object for component imports: Permissions.MANAGE_SERVER etc.
export const Permissions = {
  MANAGE_SERVER,
  MANAGE_ROLES,
  MANAGE_ROLES_ASSIGN,
  MANAGE_CHANNELS,
  MANAGE_CRYPTO_ROTATION,
  VIEW_AUDIT_LOG,
  INVITE,
  KICK,
  BAN,
  VIEW_TEXT_CHANNELS,
  VIEW_VOICE_CHANNELS,
  SEND_MESSAGES,
  READ_MESSAGE_HISTORY,
  MANAGE_OWN_MESSAGES,
  MANAGE_ALL_MESSAGES,
  PIN_MESSAGES,
  JOIN_VOICE,
  SPEAK,
  MUTE_MEMBERS,
  DEAFEN_MEMBERS,
  MOVE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
  DEAFEN_MEMBERS_ANY_RANK,
  MOVE_MEMBERS_ANY_RANK,
  SCREEN_SHARE,
  ATTACH_FILES,
  USE_EXTERNAL_EMOJI,
  MENTION_EVERYONE,
  MENTION_ROLES,
  MENTION_USERS,
  MANAGE_DEV_RESOURCES,
  MANAGE_CHANNEL_PERMISSIONS,
  VIDEO,
  TIMEOUT_MEMBERS,
  MANAGE_SUBSCRIPTION,
  INITIATE_AFTERBURNER_BOOST,
  ADMINISTRATOR,
} as const;

/**
 * Reports whether a principal has ownership or delegated role authority to set
 * up a new Mach server subscription.
 */
export function canManageServerSubscriptionSetup(
  isOwner: boolean,
  allowRoleManagement: boolean,
  effectivePerms: bigint
): boolean {
  if (isOwner) return true;
  if (!allowRoleManagement) return false;
  return hasPermission(effectivePerms, MANAGE_SUBSCRIPTION);
}

/**
 * Reports whether a principal can initiate or cancel an Afterburner crowd-funded
 * boost pool for a server. Server-level `allow_afterburner` gates everyone,
 * including the owner.
 */
export function canInitiateAfterburner(
  isOwner: boolean,
  allowAfterburner: boolean,
  effectivePerms: bigint
): boolean {
  if (!allowAfterburner) return false;
  if (isOwner) return true;
  return hasPermission(effectivePerms, INITIATE_AFTERBURNER_BOOST);
}

/**
 * Count the number of set bits in a permission bitfield.
 *
 * Non-bigint input is decoded via {@link parsePermissions}, whose strict-decimal
 * regex fails closed to `0n` on anything the wire never emits (hex, a negative
 * sign, a non-integer). A bare `BigInt(n || 0)` accepted `"0x40"` as hex and threw
 * a `RangeError` on `1.5` instead of returning 0 (#3406).
 */
export function countBits(n: number | string | bigint): number {
  let v = typeof n === 'bigint' ? n : parsePermissions(n);
  let count = 0;
  while (v > 0n) {
    if (v & 1n) count++;
    v >>= 1n;
  }
  return count;
}

/** Check if a bitfield has a specific permission */
export function hasPermission(bitfield: bigint, perm: bigint): boolean {
  // Administrator bypasses all permission checks
  if ((bitfield & ADMINISTRATOR) !== 0n) return true;
  return (bitfield & perm) !== 0n;
}

/**
 * Whether a bitfield holds every bit of `need`. Administrator passes, as in
 * {@link hasPermission}. Use this for a parent plus its any-rank bit: an any-of
 * test would pass on the any-rank bit alone.
 */
export function hasAllPermissions(bitfield: bigint, need: bigint): boolean {
  if ((bitfield & ADMINISTRATOR) !== 0n) return true;
  return (bitfield & need) === need;
}

/** Add a permission to a bitfield */
export function addPermission(bitfield: bigint, perm: bigint): bigint {
  return bitfield | perm;
}

/** Remove a permission from a bitfield */
export function removePermission(bitfield: bigint, perm: bigint): bigint {
  return bitfield & ~perm;
}

/** A bitfield as it arrives on the wire: a decimal string, or a pre-#3406 number. */
type WireBitfield = string | number | undefined;

/**
 * Strictly decode a wire bitfield, or null when the value is not one. The wire
 * form is a decimal string (#3406). A number is what a pre-#3406 control plane
 * sends, and is exact as a safe non-negative integer. Above 2^53 it may have
 * lost its low bits, so decoding it as-is would yield a different, still
 * plausible bitfield, and it is refused. An exactly representable number such
 * as 2^62 + 1024 is refused as well: nothing on the wire says it was not
 * rounded. parseEffectivePermissions below relaxes this for one case only.
 */
function decodeBitfield(value: unknown): bigint | null {
  // The server's masks are int64 (at most 19 digits). The cap keeps a hostile
  // or broken server from handing the renderer a megabyte bigint (#326 review).
  if (typeof value === 'string') return /^\d{1,20}$/.test(value) ? BigInt(value) : null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  return null;
}

/**
 * The legacy Administrator decode, sound for EFFECTIVE permissions only.
 *
 * A number in (2^62, 2^63] carries bit 62: the server's int64 tops out at
 * 2^63 - 1, and every value from 2^63 - 512 up rounds to exactly 2^63 as a
 * float, so 2^63 itself is included. Bit 62 is an administrator's value, of
 * which the Administrator grant is the one fact that survives rounding. It
 * decodes to that grant alone, which hasPermission treats as every permission,
 * so an administrator keeps their controls on an older server.
 *
 * That is sound only where the Administrator bit subsumes every other, which
 * is true of an effective-permission response and false of an override or
 * role mask, a literal set of bits (Codex review, round seven). A mask such as
 * deny = 2^62 + 1024 would lose its low bit, so masks go through
 * parsePermissions, which refuses it, and an editor that writes a mask back
 * checks parseExactPermissions first.
 *
 * 2^62 itself is excluded (Codex review, round six). Every value from
 * 2^62 - 256 up rounds to it, and those carry bits 8 through 61 but not bit
 * 62: a role an owner can write through UpdateRole. No value without bit 62
 * rounds above 2^62, so the strict bound admits only values that carry it. An
 * administrator arrives above 2^62 in practice, because every member holds the
 * managed @all role, whose permissions cannot change and whose view and send
 * bits keep the value at least 2^62 + 1024. The exception is a server created
 * before @all existed: an administrator there whose other bits sum to at most
 * 512 reads as no grant from an older server. That is display only, since the
 * server decides every action, and ends when the control plane reaches #3406,
 * which sends exact strings.
 *
 * A number above 2^53 without bit 62 can exist, because an owner may store
 * undefined high bits through UpdateRole, but it carries no Administrator
 * grant and its low bits are scrambled, so it fails closed. So does anything
 * above 2^63, which no int64 rounds to.
 */
function decodeLegacyAdministrator(value: unknown): bigint | null {
  return typeof value === 'number' && value > 2 ** 62 && value <= 2 ** 63 ? ADMINISTRATOR : null;
}

/**
 * Decode a permission MASK exactly, or null when it cannot be read bit for bit.
 *
 * A caller that writes the mask back, such as the override editor, must refuse
 * to edit a mask this rejects. parsePermissions' 0n fallback is safe to display
 * but not to save: the editor would show an empty mask, and a Save would erase
 * every bit the mask held, its denies included (Codex review, round seven).
 */
export function parseExactPermissions(value: WireBitfield): bigint | null {
  return decodeBitfield(value);
}

/**
 * Parse a permission MASK (an override's allow or deny, a role's permissions)
 * or any bitfield read literally, bit for bit. Fails closed to 0n.
 */
export function parsePermissions(permsStr: WireBitfield): bigint {
  // Strict decimal, because `BigInt()` alone does NOT fail closed and this
  // function's whole contract is that it does. `BigInt` accepts `0x40`, `0o100`,
  // `0b1000000`, `+64`, and surrounding whitespace — none of which the wire
  // format permits — and, worse, it accepts `-1` without throwing. A negative
  // sign-extends under BigInt's two's-complement `&`, which SETS bit 62, and
  // `hasPermission` short-circuits on that bit and returns true for every
  // permission. So the one input shape that most needs to be refused was the
  // one that granted everything.
  //
  // No writer can currently emit a negative — `strconv.FormatInt` on a
  // COALESCE'd BIT_OR only produces plain non-negative decimal — so this is
  // hardening, not a live defect. It is worth the regex anyway: the failure
  // direction is OPEN, and this decode is the only thing standing between a
  // wire value and a permission check (red-team, PR #3350). Anything but a
  // string or a number is refused too: BigInt() stringifies an array first, so
  // ['-1'] would decode to -1n (red-team, #3406).
  return decodeBitfield(permsStr) ?? 0n;
}

/**
 * Parse an EFFECTIVE-permission response: a server's or channel's resolved
 * permissions for the caller, or the voice join's. Exactly parsePermissions,
 * plus the legacy Administrator decode above for a pre-#3406 server's
 * rounded numeric value. Never use it for a mask.
 */
export function parseEffectivePermissions(permsStr: WireBitfield): bigint {
  return decodeBitfield(permsStr) ?? decodeLegacyAdministrator(permsStr) ?? 0n;
}

/**
 * Permission metadata for the UI toggle grid.
 * Grouped by category for display.
 */
export interface PermissionInfo {
  key: string;
  bit: bigint;
  label: string;
  description: string;
  /**
   * Granting this bit on a server that enforces MFA for dangerous actions needs
   * a verified second factor (#3456 §3.7). Which bits the server actually gates
   * is its decision; this only lets the grid say so before a save is refused.
   */
  dangerous?: true;
  /** The row's in-row "any rank" sub-permission, in effect only while its parent is on. */
  anyRank?: AnyRankInfo;
}

export interface AnyRankInfo {
  bit: bigint;
  label: string;
  helper: string;
}

const ANY_RANK_HELPER = 'Also act on members ranked above them, including the Owner.';

export interface PermissionCategory {
  name: string;
  /** A line under the group header, such as which channel types the group reaches. */
  note?: string;
  permissions: PermissionInfo[];
}

export const PERMISSION_CATEGORIES: PermissionCategory[] = [
  {
    name: 'General',
    permissions: [
      {
        key: 'VIEW_TEXT_CHANNELS',
        bit: VIEW_TEXT_CHANNELS,
        label: 'View Text Channels',
        description: 'See text and bulletin channels in the channel list',
      },
      {
        key: 'VIEW_VOICE_CHANNELS',
        bit: VIEW_VOICE_CHANNELS,
        label: 'View Voice Channels',
        description: 'See voice channels in the channel list',
      },
      {
        key: 'MANAGE_CHANNELS',
        bit: MANAGE_CHANNELS,
        label: 'Manage Channels',
        description: 'Create, edit, and delete channels',
      },
      {
        key: 'MANAGE_CHANNEL_PERMISSIONS',
        bit: MANAGE_CHANNEL_PERMISSIONS,
        label: 'Manage Permissions',
        description: 'Change channel and category permission overrides',
      },
      {
        key: 'MANAGE_SERVER',
        bit: MANAGE_SERVER,
        label: 'Manage Server',
        description: 'Edit server settings, icon, and banner',
      },
      {
        key: 'VIEW_AUDIT_LOG',
        bit: VIEW_AUDIT_LOG,
        label: 'View Audit Log',
        description: 'View the server audit log',
      },
    ],
  },
  {
    name: 'Membership',
    permissions: [
      {
        key: 'INVITE',
        bit: INVITE,
        label: 'Create Invite',
        description: 'Create server invite links',
      },
      {
        key: 'KICK',
        bit: KICK,
        label: 'Kick Members',
        description: 'Remove members from the server',
      },
      {
        key: 'BAN',
        bit: BAN,
        label: 'Ban Members',
        description: 'Permanently ban members from the server',
      },
      {
        key: 'MENTION_EVERYONE',
        bit: MENTION_EVERYONE,
        label: 'Mention All and Here',
        description: 'Use @all and @here mentions',
      },
      {
        key: 'MENTION_ROLES',
        bit: MENTION_ROLES,
        label: 'Mention Roles',
        description: 'Mention roles that are set as mentionable',
      },
      {
        key: 'MENTION_USERS',
        bit: MENTION_USERS,
        label: 'Mention Users',
        description: 'Mention individual users with @username',
      },
    ],
  },
  {
    name: 'Text Channels',
    permissions: [
      {
        key: 'SEND_MESSAGES',
        bit: SEND_MESSAGES,
        label: 'Send Messages',
        description: 'Send text messages in channels',
      },
      {
        key: 'READ_MESSAGE_HISTORY',
        bit: READ_MESSAGE_HISTORY,
        label: 'Read Message History',
        description: 'Read past messages in channels',
      },
      {
        key: 'MANAGE_OWN_MESSAGES',
        bit: MANAGE_OWN_MESSAGES,
        label: 'Manage Own Messages',
        description: 'Edit and delete your own messages',
      },
      {
        key: 'MANAGE_ALL_MESSAGES',
        bit: MANAGE_ALL_MESSAGES,
        label: 'Manage All Messages',
        description: 'Delete any message and suppress embeds (moderation)',
      },
      {
        key: 'PIN_MESSAGES',
        bit: PIN_MESSAGES,
        label: 'Pin Messages',
        description: 'Pin or unpin messages in channels',
      },
      {
        key: 'ATTACH_FILES',
        bit: ATTACH_FILES,
        label: 'Attach Files',
        description: 'Upload files and images in channels',
      },
      {
        key: 'USE_EXTERNAL_EMOJI',
        bit: USE_EXTERNAL_EMOJI,
        label: 'Use Other Server Emojis',
        description: 'Use custom emoji from other servers',
      },
    ],
  },
  {
    name: 'Voice Channels',
    permissions: [
      {
        key: 'JOIN_VOICE',
        bit: JOIN_VOICE,
        label: 'Join Voice',
        description: 'Connect to voice channels',
      },
      { key: 'SPEAK', bit: SPEAK, label: 'Speak', description: 'Transmit audio in voice channels' },
      {
        key: 'SCREEN_SHARE',
        bit: SCREEN_SHARE,
        label: 'Screen Share',
        description: 'Share your screen in voice channels',
      },
      {
        key: 'VIDEO',
        bit: VIDEO,
        label: 'Video',
        description: 'Enable camera/video in voice channels',
      },
      {
        key: 'MUTE_MEMBERS',
        bit: MUTE_MEMBERS,
        label: 'Mute Members',
        description: 'Server-mute other members',
        anyRank: { bit: MUTE_MEMBERS_ANY_RANK, label: 'Mute any rank', helper: ANY_RANK_HELPER },
      },
      {
        key: 'TIMEOUT_MEMBERS',
        bit: TIMEOUT_MEMBERS,
        label: 'Timeout Members',
        description: 'Temporarily bar members from sending messages and joining voice',
      },
      {
        key: 'DEAFEN_MEMBERS',
        bit: DEAFEN_MEMBERS,
        label: 'Deafen Members',
        description: 'Server-deafen other members',
        anyRank: {
          bit: DEAFEN_MEMBERS_ANY_RANK,
          label: 'Deafen any rank',
          helper: ANY_RANK_HELPER,
        },
      },
      {
        key: 'MOVE_MEMBERS',
        bit: MOVE_MEMBERS,
        label: 'Move Members',
        description: 'Move members between voice channels',
        anyRank: { bit: MOVE_MEMBERS_ANY_RANK, label: 'Move any rank', helper: ANY_RANK_HELPER },
      },
    ],
  },
  {
    name: 'Roles',
    permissions: [
      {
        key: 'MANAGE_ROLES',
        bit: MANAGE_ROLES,
        label: 'Manage Roles',
        description: 'Create, edit, and delete roles',
      },
      {
        key: 'MANAGE_ROLES_ASSIGN',
        bit: MANAGE_ROLES_ASSIGN,
        label: 'Assign Roles',
        description: 'Assign and unassign roles to members',
      },
    ],
  },
  {
    name: 'Advanced',
    permissions: [
      {
        key: 'MANAGE_CRYPTO_ROTATION',
        bit: MANAGE_CRYPTO_ROTATION,
        label: 'Manage E2EE Keys',
        description: 'Manually rotate encryption keys',
        dangerous: true,
      },
      {
        key: 'MANAGE_DEV_RESOURCES',
        bit: MANAGE_DEV_RESOURCES,
        label: 'Manage Developer Resources',
        description: 'Manage webhooks, API keys, and bot access for this server',
        dangerous: true,
      },
      {
        key: 'MANAGE_SUBSCRIPTION',
        bit: MANAGE_SUBSCRIPTION,
        label: 'Manage Server Subscription',
        description:
          'Allow setting up a Mach server boost when the server owner enables role subscription management',
      },
      {
        key: 'INITIATE_AFTERBURNER_BOOST',
        bit: INITIATE_AFTERBURNER_BOOST,
        label: 'Initiate Afterburner Boost',
        description:
          'Allow starting or canceling an Afterburner crowd-funded boost pool when enabled by the server owner',
      },
      {
        key: 'ADMINISTRATOR',
        bit: ADMINISTRATOR,
        label: 'Administrator',
        description: 'Grants all permissions and bypasses channel overrides',
        dangerous: true,
      },
    ],
  },
];

// ─── Channel and category override catalog (#326) ──────────────────────────
//
// The bits an override may hold, per channel type. Must equal the control
// plane's per-type sets and their union (SH#452 §6); a pin test compares them
// with a fixture of those literals. The server advertises its own set on the
// list GETs, which wins; these are the fallback for a server that does not.

/** Text and bulletin channels: bits 3, 10-15, 22, 24, 26, 27, 30. */
export const TEXT_CHANNEL_OVERRIDABLE = 1296104456n;
/**
 * Voice channels: bits 3, 9, 11-22, 24, 26-28, 30, 33-35. No bit 10: every
 * voice view check uses bit 9 (SH#452 D-M12).
 */
export const VOICE_CHANNEL_OVERRIDABLE = 61698210312n;
/** Categories reach both channel types, so they take the union. */
export const CATEGORY_OVERRIDABLE = TEXT_CHANNEL_OVERRIDABLE | VOICE_CHANNEL_OVERRIDABLE;

export type OverrideScope = 'text' | 'bulletin' | 'voice' | 'category';

const PINNED_OVERRIDABLE: Record<OverrideScope, bigint> = {
  text: TEXT_CHANNEL_OVERRIDABLE,
  bulletin: TEXT_CHANNEL_OVERRIDABLE,
  voice: VOICE_CHANNEL_OVERRIDABLE,
  category: CATEGORY_OVERRIDABLE,
};

/**
 * The bits an override in `scope` may hold. `advertised` is the server's
 * `overridable_permissions`. Without it the server predates SH#452 PR 2, which
 * gives bit 30 and the any-rank bits no meaning, so the fallback leaves them out.
 */
export function overridableMask(scope: OverrideScope, advertised?: bigint): bigint {
  if (advertised !== undefined) return advertised;
  return PINNED_OVERRIDABLE[scope] & ~(MANAGE_CHANNEL_PERMISSIONS | ANY_RANK_PERMISSIONS);
}

const ROLE_ROWS = PERMISSION_CATEGORIES.flatMap((c) => c.permissions);
const BIT_NAMES = new Map<bigint, string>(
  ROLE_ROWS.flatMap((p) => [
    [p.bit, p.label],
    ...(p.anyRank ? [[p.anyRank.bit, p.anyRank.label] as const] : []),
  ])
);

/** A role row reused with channel copy. Throws at load if the bit has no role row. */
function inChannel(bit: bigint, copy: Partial<PermissionInfo>): PermissionInfo {
  const base = ROLE_ROWS.find((p) => p.bit === bit);
  if (!base) throw new Error(`No permission row for bit ${bit}`);
  return { ...base, ...copy };
}

const VIEW_REVOKES_KEYS = 'Taking this away also revokes their encryption keys.';

const CHANNEL_GENERAL_TAIL = [
  inChannel(MANAGE_CHANNELS, {
    label: 'Manage Channel',
    description: "Edit this channel's name, topic and settings, and delete it.",
  }),
  inChannel(MANAGE_CHANNEL_PERMISSIONS, {
    description: 'Change who can do what in this channel.',
  }),
];

const CHANNEL_TEXT_ROWS = [
  inChannel(SEND_MESSAGES, { description: 'Send messages in this channel.' }),
  inChannel(READ_MESSAGE_HISTORY, { description: 'Read past messages in this channel.' }),
  inChannel(ATTACH_FILES, { description: 'Upload files and images in this channel.' }),
  inChannel(PIN_MESSAGES, { description: 'Pin or unpin messages in this channel.' }),
  inChannel(MANAGE_OWN_MESSAGES, { description: 'Edit and delete their own messages.' }),
  inChannel(MANAGE_ALL_MESSAGES, {
    description: 'Delete any message in this channel.',
  }),
  inChannel(MENTION_EVERYONE, { description: 'Use @all and @here in this channel.' }),
  inChannel(MENTION_ROLES, { description: 'Mention mentionable roles in this channel.' }),
  inChannel(MENTION_USERS, { description: 'Mention individual members in this channel.' }),
];

const CHANNEL_VOICE_ROWS = [
  inChannel(JOIN_VOICE, { description: 'Connect to this channel.' }),
  inChannel(SPEAK, { description: 'Transmit audio in this channel.' }),
  inChannel(VIDEO, { description: 'Turn on their camera in this channel.' }),
  inChannel(SCREEN_SHARE, { description: 'Share their screen in this channel.' }),
  inChannel(MUTE_MEMBERS, {
    description:
      'Mute members in this channel. This is a session mute only, not the server-wide one.',
  }),
  inChannel(DEAFEN_MEMBERS, {
    description:
      'Deafen members in this channel. This is a session deafen only, not the server-wide one.',
  }),
  inChannel(MOVE_MEMBERS, { description: 'Move members into and out of this channel.' }),
];

/** Drop the rows `mask` does not hold, then any group left empty. */
function limitTo(groups: PermissionCategory[], mask: bigint): PermissionCategory[] {
  return groups
    .map((g) => ({ ...g, permissions: g.permissions.filter((p) => (p.bit & mask) !== 0n) }))
    .filter((g) => g.permissions.length > 0);
}

/** The override editor's groups for one channel (#326 spec §5). */
export function channelCatalog(
  type: 'text' | 'voice' | 'bulletin',
  advertised?: bigint
): PermissionCategory[] {
  const view = inChannel(type === 'voice' ? VIEW_VOICE_CHANNELS : VIEW_TEXT_CHANNELS, {
    label: 'View Channel',
    description: `See this channel. ${VIEW_REVOKES_KEYS}`,
  });
  const general = { name: 'General', permissions: [view, ...CHANNEL_GENERAL_TAIL] };
  const groups =
    type === 'voice'
      ? [
          general,
          { name: 'Voice', permissions: CHANNEL_VOICE_ROWS },
          {
            name: 'Voice Chat',
            note: 'Voice channels include a text chat, so these apply here too.',
            permissions: CHANNEL_TEXT_ROWS,
          },
        ]
      : [general, { name: 'Text', permissions: CHANNEL_TEXT_ROWS }];
  return limitTo(groups, overridableMask(type, advertised));
}

/** The override editor's groups for a category. Voice Chat rows are the Text rows. */
export function categoryCatalog(advertised?: bigint): PermissionCategory[] {
  const groups = [
    {
      name: 'General',
      note: 'Applies to every channel in this category unless a channel overrides it.',
      permissions: [
        inChannel(VIEW_TEXT_CHANNELS, {
          description: `See the text and bulletin channels in this category. ${VIEW_REVOKES_KEYS}`,
        }),
        inChannel(VIEW_VOICE_CHANNELS, {
          description: `See the voice channels in this category. ${VIEW_REVOKES_KEYS}`,
        }),
        ...CHANNEL_GENERAL_TAIL,
      ],
    },
    {
      name: 'Text',
      note: 'Also applies to the chat in voice channels.',
      permissions: CHANNEL_TEXT_ROWS,
    },
    { name: 'Voice', permissions: CHANNEL_VOICE_ROWS },
  ];
  return limitTo(groups, overridableMask('category', advertised));
}

/** Names for a set of bits, for refusals. A bit with no row reads as unknown. */
export function permissionNames(bits: bigint): string[] {
  const names: string[] = [];
  // `bits > 0n` keeps a negative from looping forever: -1n >> i never reaches 0n.
  for (let i = 0n; bits > 0n && bits >> i !== 0n; i++) {
    const bit = 1n << i;
    if ((bits & bit) === 0n) continue;
    names.push(BIT_NAMES.get(bit) ?? `Unknown permission (bit ${i})`);
  }
  return names;
}
