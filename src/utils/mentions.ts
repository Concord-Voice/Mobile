/* eslint-disable no-bitwise -- MessagePack binary wire framing */
/**
 * Pure-TS mention parsing, resolution, and minimal msgpack addendum encoding.
 * Ported from Desktop desktop/src/renderer/utils/messaging/mentions.ts without
 * adding an external @msgpack/msgpack dependency.
 */
import { bytesToBase64 } from './base64url';
import { utf8Encode } from './utf8';

export interface ParsedMention {
  type: 'user' | 'role' | 'everyone' | 'here';
  raw: string;
  start: number;
  end: number;
  id?: string;
  label: string;
}

export interface MentionAddendum {
  u?: string[];
  r?: string[];
  e?: boolean;
  h?: boolean;
}

export interface MentionResolveContext {
  members: Map<string, string>;
  displayNames: Map<string, string>;
  roles: Map<string, string>;
}

const MENTION_RE = /@([a-zA-Z0-9_.-]{1,64})/g;

export function parseMentions(
  text: string,
  context: MentionResolveContext,
): ParsedMention[] {
  const results: ParsedMention[] = [];
  MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_RE.exec(text)) !== null) {
    const start = match.index;
    if (start > 0 && /[a-zA-Z0-9_]/.test(text[start - 1])) {
      continue;
    }
    const raw = match[0];
    const token = match[1];
    const lower = token.toLowerCase();
    const end = start + raw.length;

    if (lower === 'all' || lower === 'everyone') {
      results.push({ type: 'everyone', raw, start, end, label: 'all' });
      continue;
    }
    if (lower === 'here' || lower === 'online') {
      results.push({ type: 'here', raw, start, end, label: 'here' });
      continue;
    }
    const roleId = context.roles.get(lower);
    if (roleId) {
      results.push({ type: 'role', raw, start, end, id: roleId, label: token });
      continue;
    }
    const userId =
      context.members.get(token) ?? context.displayNames.get(lower);
    if (userId) {
      results.push({ type: 'user', raw, start, end, id: userId, label: token });
    }
  }
  return results;
}

export function buildMentionAddendum(
  mentions: ParsedMention[],
): MentionAddendum | null {
  const users = new Set<string>();
  const roles = new Set<string>();
  let everyone = false;
  let here = false;
  for (const m of mentions) {
    if (m.type === 'user' && m.id) {
      users.add(m.id);
    } else if (m.type === 'role' && m.id) {
      roles.add(m.id);
    } else if (m.type === 'everyone') {
      everyone = true;
    } else if (m.type === 'here') {
      here = true;
    }
  }
  const addendum: MentionAddendum = {};
  if (users.size > 0) {
    addendum.u = Array.from(users);
  }
  if (roles.size > 0) {
    addendum.r = Array.from(roles);
  }
  if (everyone) {
    addendum.e = true;
  }
  if (here) {
    addendum.h = true;
  }
  return Object.keys(addendum).length > 0 ? addendum : null;
}

function encodeMsgpackString(value: string, out: number[]): void {
  const bytes = utf8Encode(value);
  const len = bytes.length;
  if (len <= 31) {
    out.push(0xa0 | len);
  } else if (len <= 0xff) {
    out.push(0xd9, len);
  } else if (len <= 0xffff) {
    out.push(0xda, (len >> 8) & 0xff, len & 0xff);
  } else {
    throw new Error('Mention string too long');
  }
  for (let i = 0; i < len; i++) {
    out.push(bytes[i]);
  }
}

function encodeMsgpackStringArray(values: string[], out: number[]): void {
  const len = values.length;
  if (len <= 15) {
    out.push(0x90 | len);
  } else if (len <= 0xffff) {
    out.push(0xdc, (len >> 8) & 0xff, len & 0xff);
  } else {
    throw new Error('Mention array too long');
  }
  for (const v of values) {
    encodeMsgpackString(v, out);
  }
}

/**
 * Encodes a MentionAddendum as a base64 MessagePack binary map.
 */
export function encodeMentionAddendum(addendum: MentionAddendum): string {
  const entries: Array<[string, string[] | boolean]> = [];
  if (addendum.u && addendum.u.length > 0) {
    entries.push(['u', addendum.u]);
  }
  if (addendum.r && addendum.r.length > 0) {
    entries.push(['r', addendum.r]);
  }
  if (addendum.e) {
    entries.push(['e', true]);
  }
  if (addendum.h) {
    entries.push(['h', true]);
  }

  const out: number[] = [0x80 | entries.length];
  for (const [key, val] of entries) {
    encodeMsgpackString(key, out);
    if (typeof val === 'boolean') {
      out.push(val ? 0xc3 : 0xc2);
    } else {
      encodeMsgpackStringArray(val, out);
    }
  }
  return bytesToBase64(new Uint8Array(out));
}
