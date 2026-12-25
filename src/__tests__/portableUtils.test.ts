/* eslint-disable no-bitwise -- tests for bitfield and codec helpers */
import {
  classifyError,
  DMRotationError,
  E2EEEpochClaimStaleError,
  E2EEInitTeardownError,
  E2EEKeyUnavailableError,
  isPendingKeyError,
  type E2EEKeyErrorCode,
} from '../protocol/e2eeErrors';
import {
  encodeNonmediaContext,
  parseNonmediaContext,
  type NonmediaContext,
} from '../protocol/nonmediaContext';
import type { Role } from '../types/server';
import {
  base64ToBytes,
  base64urlToBuffer,
  bufferToBase64url,
  bytesToBase64,
} from '../utils/base64url';
import {
  contrastRatio,
  deriveBrandPair,
  isValidHex,
  pickReadableTextColor,
  relativeLuminance,
} from '../utils/colorMath';
import { peerName } from '../utils/dm';
import { getThreadName } from '../utils/dmThreadName';
import { unwrapGifEnvelope, wrapGifEnvelope } from '../utils/gifEnvelope';
import {
  applyTrustDomainToPolicy,
  DEFAULT_LINK_PREVIEW_POLICY,
  deriveCoarseAllowEmbeddedContent,
  deriveTrustDomain,
  evaluateLinkPreviewPolicy,
  isIpLiteralHost,
  normalizeDomainEntry,
  sanitizeLinkPreviewPolicy,
  stripUrlTrackingParams,
} from '../utils/linkPreview';
import {
  buildMentionAddendum,
  encodeMentionAddendum,
  parseMentions,
} from '../utils/mentions';
import {
  evaluateEdit,
  getCounterAnnouncement,
  getCounterLevel,
  getOverLimitReason,
  isCounterVisible,
} from '../utils/messageCharLimit';
import {
  describeMessagePreview,
  formatCallEventPreview,
  formatMessagePreview,
  truncateSenderName,
} from '../utils/messagePreview';
import {
  applyEmbedSuppressionRatchet,
  evaluateMessageLinkPreview,
} from '../utils/messageSanitizer';
import {
  addPermission,
  ADMINISTRATOR,
  countBits,
  hasAllPermissions,
  hasPermission,
  MANAGE_SERVER,
  MUTE_MEMBERS,
  MUTE_MEMBERS_ANY_RANK,
  parseEffectivePermissions,
  parseExactPermissions,
  parsePermissions,
  removePermission,
  SEND_MESSAGES,
} from '../utils/permissions';
import { errorMessage, errorName } from '../utils/redactError';
import {
  isRenderableMarkdown,
  MAX_RENDERABLE_MD_BYTES,
} from '../utils/renderableMarkdown';
import {
  buildReorderPayload,
  evaluateReorderPrecondition,
  moveWithinBand,
  partitionRoleHierarchy,
} from '../utils/roleHierarchy';
import {
  identityInitialStyle,
  PROTOTYPE_THEME_NAMES,
  resolvePresetColors,
  resolveUserColors,
  SCHEME_ACCENTS,
} from '../utils/schemeColors';
import { combine, split } from '../utils/shamir';
import { utf8ByteLength, utf8Decode, utf8Encode } from '../utils/utf8';
import { assertValidUUID, isValidUUID } from '../utils/uuid';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const UUID3 = '33333333-3333-4333-8333-333333333333';
const UUID4 = '44444444-4444-4444-8444-444444444444';
const TS = '2026-12-25T09:00:00Z';

function makeRole(
  overrides: Partial<Role> & { id: string; name: string; position: number },
): Role {
  return {
    server_id: UUID1,
    permissions: '0',
    is_default: false,
    is_managed: false,
    display_separately: false,
    mentionable: false,
    created_at: TS,
    updated_at: TS,
    ...overrides,
  };
}

describe('utf8', () => {
  it('encodes, decodes, and measures ASCII, multibyte, and 4-byte emoji', () => {
    const samples = [
      ['', 0],
      ['hello', 5],
      ['café', 5],
      ['中€', 6],
      ['🚀✨', 7],
    ] as const;

    for (const [text, expectedBytes] of samples) {
      expect(utf8ByteLength(text)).toBe(expectedBytes);
      const encoded = utf8Encode(text);
      expect(encoded.byteLength).toBe(expectedBytes);
      expect(utf8Decode(encoded)).toBe(text);
    }
  });

  it('rejects lone UTF-16 surrogates', () => {
    expect(() => utf8ByteLength('\ud800')).toThrow('lone high surrogate');
    expect(() => utf8Encode('\ud800a')).toThrow('lone high surrogate');
    expect(() => utf8ByteLength('\udc00')).toThrow('lone low surrogate');
    expect(() => utf8Encode('a\udfff')).toThrow('lone low surrogate');
  });

  it.each([
    ['truncated 2-byte', new Uint8Array([0xc2])],
    ['bad continuation', new Uint8Array([0xc2, 0x00])],
    ['overlong 2-byte', new Uint8Array([0xc0, 0xaf])],
    ['overlong 3-byte', new Uint8Array([0xe0, 0x80, 0xaf])],
    ['UTF-16 surrogate in UTF-8', new Uint8Array([0xed, 0xa0, 0x80])],
    ['out-of-range code point', new Uint8Array([0xf4, 0x90, 0x80, 0x80])],
    ['unexpected leading byte', new Uint8Array([0x80])],
    ['invalid 0xff byte', new Uint8Array([0xff])],
  ])('rejects invalid UTF-8 (%s)', (_label, bytes) => {
    expect(() => utf8Decode(bytes)).toThrow('Invalid UTF-8');
  });
});

describe('base64url and base64', () => {
  it('round-trips empty and arbitrary byte lengths through base64 and base64url', () => {
    const samples = [
      new Uint8Array([]),
      new Uint8Array([0]),
      new Uint8Array([0xfb, 0xff]),
      new Uint8Array([0xfb, 0xff, 0xbe, 0x01, 0x02]),
    ];

    for (const bytes of samples) {
      const b64 = bytesToBase64(bytes);
      expect(base64ToBytes(b64)).toEqual(bytes);

      const buf = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      );
      const b64u = bufferToBase64url(buf);
      expect(b64u).not.toMatch(/[+/=]/);
      expect(new Uint8Array(base64urlToBuffer(b64u))).toEqual(bytes);
    }
  });

  it('rejects non-canonical and invalid base64/base64url inputs', () => {
    // 'BA==' is canonical for [0x04]; 'BB==' sets a non-canonical trailing pad bit.
    expect(base64ToBytes('BA==')).toEqual(new Uint8Array([0x04]));
    expect(() => base64ToBytes('BB==')).toThrow('Non-canonical base64');
    expect(() => base64ToBytes('abc')).toThrow('Invalid base64');
    expect(() => base64ToBytes('ab=d')).toThrow('Invalid base64');
    expect(() => base64ToBytes('ab c')).toThrow('Invalid base64');
    expect(() => base64urlToBuffer('abc+def')).toThrow('Invalid base64url');
    expect(() => base64urlToBuffer('abc=')).toThrow('Invalid base64url');
  });
});

describe('shamir', () => {
  function deterministicRng(seedStart = 17) {
    let state = seedStart;
    return (length: number): Uint8Array => {
      const out = new Uint8Array(length);
      for (let i = 0; i < length; i++) {
        state = (state * 1103515245 + 12345) & 0x7fffffff;
        out[i] = (state >> 16) & 0xff;
      }
      return out;
    };
  }

  it('round-trips 2-of-3 and 3-of-5 secrets with deterministic rng', () => {
    const secret = new Uint8Array([0, 1, 42, 128, 255, 19, 99, 7]);
    const shares2of3 = split(secret, 3, 2, deterministicRng(1));
    expect(combine([shares2of3[0], shares2of3[1]])).toEqual(secret);
    expect(combine([shares2of3[0], shares2of3[2]])).toEqual(secret);
    expect(combine([shares2of3[1], shares2of3[2]])).toEqual(secret);

    const shares3of5 = split(secret, 5, 3, deterministicRng(99));
    expect(combine([shares3of5[0], shares3of5[2], shares3of5[4]])).toEqual(secret);
    expect(combine([shares3of5[1], shares3of5[3], shares3of5[4]])).toEqual(secret);
    // 2 shares for a k=3 scheme do not recover the secret.
    expect(combine([shares3of5[0], shares3of5[1]])).not.toEqual(secret);
  });

  it('rejects invalid thresholds, counts, duplicates, and length mismatches', () => {
    const secret = new Uint8Array([1, 2, 3]);
    const rng = deterministicRng();
    expect(() => split(secret, 3, 1, rng)).toThrow('Threshold must be at least 2');
    expect(() => split(secret, 2, 3, rng)).toThrow('Number of shares must be >= threshold');
    expect(() => split(secret, 256, 2, rng)).toThrow('Maximum 255 shares');
    expect(() => split(secret, 3, 2, () => new Uint8Array(0))).toThrow(
      'Random source returned unexpected length',
    );

    const shares = split(secret, 3, 2, rng);
    expect(() => combine([shares[0]])).toThrow('Need at least 2 shares');
    expect(() => combine([shares[0], shares[0]])).toThrow('Duplicate share index');
    expect(() =>
      combine([shares[0], { index: 2, data: new Uint8Array([1, 2]) }]),
    ).toThrow('Share lengths must match');
    expect(() =>
      combine([shares[0], { index: 0, data: new Uint8Array(3) }]),
    ).toThrow('Share index must be in 1..255');
  });
});

describe('nonmediaContext', () => {
  const bytes16 = bytesToBase64(new Uint8Array(16).fill(1));
  const bytes48 = bytesToBase64(new Uint8Array(48).fill(2));

  const validContexts: NonmediaContext[] = [
    {
      tag: 'message-v1',
      fields: [UUID1, 'channel', UUID2, UUID3, UUID4, 1, 'message-body'],
    },
    {
      tag: 'blob-v1',
      fields: [UUID1, UUID2, 'preferences', 1],
    },
    {
      tag: 'attachment-v4',
      fields: [UUID1, 'dm', UUID2, UUID3, UUID4, 3, bytes16, 0, 2, 5, 8388608],
    },
    {
      tag: 'channel-key-capsule-v1',
      fields: [UUID1, 'channel', UUID2, 4, UUID3, 1, UUID4, bytes48],
    },
  ];

  it.each(validContexts)('round-trips %o canonically', ctx => {
    const encoded = encodeNonmediaContext(ctx);
    expect(parseNonmediaContext(encoded)).toEqual(ctx);
  });

  it('rejects invalid contexts and non-canonical encodings', () => {
    expect(() =>
      encodeNonmediaContext({
        tag: 'message-v1',
        fields: ['not-uuid', 'channel', UUID2, UUID3, UUID4, 1, 'message-body'],
      }),
    ).toThrow('Invalid non-media context');

    expect(() =>
      encodeNonmediaContext({
        tag: 'attachment-v4',
        fields: [UUID1, 'dm', UUID2, UUID3, UUID4, 1, bytes16, 0, 5, 5, 8388608],
      }),
    ).toThrow('Invalid non-media context');

    // Non-canonical JSON whitespace must fail parseNonmediaContext.
    const spaced = utf8Encode(
      `["concord-e2ee-context", 1, "blob-v1", "${UUID1}", "${UUID2}", "preferences", 1]`,
    );
    expect(() => parseNonmediaContext(spaced)).toThrow('Invalid non-media context');

    // Wrong version / prefix.
    const wrongVersion = utf8Encode(
      `["concord-e2ee-context",2,"blob-v1","${UUID1}","${UUID2}","preferences",1]`,
    );
    expect(() => parseNonmediaContext(wrongVersion)).toThrow(
      'Invalid non-media context',
    );
  });
});

describe('e2eeErrors', () => {
  it('identifies pending key errors accurately', () => {
    expect(isPendingKeyError(new E2EEKeyUnavailableError('NO_KEY_YET', true))).toBe(true);
    expect(isPendingKeyError(new E2EEKeyUnavailableError('NO_KEY_YET', false))).toBe(false);
    expect(isPendingKeyError(new E2EEKeyUnavailableError('NOT_MEMBER', true))).toBe(false);
    expect(isPendingKeyError(new Error('other'))).toBe(false);
  });

  it('classifies all E2EEKeyErrorCode variants and non-E2EE errors', () => {
    const cases: Array<[E2EEKeyErrorCode, boolean, boolean, boolean]> = [
      ['NO_KEY_YET', true, true, false],
      ['NO_KEY_YET', false, false, false],
      ['REVOKED_EPOCH', false, false, true],
      ['NOT_MEMBER', false, false, false],
      ['MALFORMED_PAYLOAD', false, false, false],
      ['INVALID_REQUEST', false, false, false],
      ['INTERNAL_ERROR', false, true, false],
    ];

    for (const [code, pending, retryable, triggerRekey] of cases) {
      const classified = classifyError(new E2EEKeyUnavailableError(code, pending));
      expect(classified.retryable).toBe(retryable);
      expect(classified.triggerRekey).toBe(triggerRekey);
      expect(classified.uxMessage.length).toBeGreaterThan(0);
    }

    expect(classifyError(new Error('network'))).toEqual({
      retryable: true,
      triggerRekey: false,
      uxMessage: 'Unable to send message',
    });
    expect(new E2EEInitTeardownError().name).toBe('E2EEInitTeardownError');
    expect(new DMRotationError('failed').name).toBe('DMRotationError');
    expect(new E2EEEpochClaimStaleError(4).currentVersion).toBe(4);
  });
});

describe('permissions & roleHierarchy', () => {
  it('parses decimal bitfields fail-closed and respects ADMINISTRATOR override', () => {
    expect(parsePermissions('1024')).toBe(1024n);
    expect(parsePermissions(2048)).toBe(2048n);
    expect(parsePermissions('-1')).toBe(0n);
    expect(parsePermissions('0x40')).toBe(0n);
    expect(parsePermissions('1.5')).toBe(0n);
    expect(parsePermissions(' 1024 ')).toBe(0n);
    expect(parsePermissions('1'.repeat(21))).toBe(0n);
    expect(parsePermissions(Number.MAX_SAFE_INTEGER + 1)).toBe(0n);

    expect(parseExactPermissions('1024')).toBe(1024n);
    expect(parseExactPermissions('-1')).toBeNull();

    // Legacy rounded float in (2^62, 2^63] decodes as ADMINISTRATOR for effective permissions only.
    const roundedAdmin = 2 ** 62 + 1024;
    expect(parsePermissions(roundedAdmin)).toBe(0n);
    expect(parseEffectivePermissions(roundedAdmin)).toBe(ADMINISTRATOR);
    expect(parseEffectivePermissions(2 ** 62)).toBe(0n);

    expect(hasPermission(ADMINISTRATOR, MANAGE_SERVER)).toBe(true);
    expect(hasPermission(SEND_MESSAGES, MANAGE_SERVER)).toBe(false);
    expect(
      hasAllPermissions(MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK, MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK),
    ).toBe(true);
    expect(
      hasAllPermissions(MUTE_MEMBERS_ANY_RANK, MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK),
    ).toBe(false);
    expect(hasAllPermissions(ADMINISTRATOR, MUTE_MEMBERS | MUTE_MEMBERS_ANY_RANK)).toBe(true);

    const added = addPermission(0n, SEND_MESSAGES);
    expect(countBits(added)).toBe(1);
    expect(removePermission(added, SEND_MESSAGES)).toBe(0n);
  });

  it('partitions role hierarchy, pins @all, locks managed roles, and validates reorder payloads', () => {
    const allRole = makeRole({
      id: UUID1,
      name: '@all',
      position: 0,
      is_default: true,
      is_managed: true,
    });
    const managedRole = makeRole({
      id: UUID2,
      name: 'BotIntegration',
      position: 3,
      is_managed: true,
    });
    const modRole = makeRole({ id: UUID3, name: 'Mod', position: 2 });
    const helperRole = makeRole({ id: UUID4, name: 'Helper', position: 1 });
    const roles = [helperRole, allRole, managedRole, modRole];

    const bounded = partitionRoleHierarchy(roles, {
      kind: 'bounded',
      maxRolePosition: 2,
    });
    expect(bounded.pinned.map(r => r.id)).toEqual([UUID1]);
    expect(bounded.managed.map(r => r.id)).toEqual([UUID2]);
    expect(bounded.aboveCeiling.map(r => r.id)).toEqual([UUID3]);
    expect(bounded.band.map(r => r.id)).toEqual([UUID4]);

    expect(
      evaluateReorderPrecondition(bounded, { kind: 'bounded', maxRolePosition: 2 }),
    ).toEqual({ kind: 'managed-gap' });
    expect(
      evaluateReorderPrecondition(bounded, { kind: 'unknown' }),
    ).toEqual({ kind: 'unknown-viewer' });

    const cleanRoles = [allRole, modRole, helperRole];
    const ownerHierarchy = partitionRoleHierarchy(cleanRoles, { kind: 'owner' });
    expect(ownerHierarchy.band.map(r => r.id)).toEqual([UUID3, UUID4]);
    expect(evaluateReorderPrecondition(ownerHierarchy, { kind: 'owner' })).toEqual({
      kind: 'ok',
    });

    const moved = moveWithinBand([UUID3, UUID4], 0, 1);
    expect(moved).toEqual([UUID4, UUID3]);
    expect(buildReorderPayload(ownerHierarchy, moved)).toEqual({
      role_ids: [UUID4, UUID3],
      __brand: 'RoleReorderPayload',
    });
    expect(() => buildReorderPayload(ownerHierarchy, [UUID3])).toThrow(
      'not a permutation',
    );
  });
});

describe('mentions', () => {
  const ctx = {
    members: new Map([['alice', UUID1]]),
    displayNames: new Map([['alice_display', UUID1]]),
    roles: new Map([['moderators', UUID2]]),
  };

  it('parses user, role, @all, and @here mentions while ignoring embedded emails', () => {
    const parsed = parseMentions(
      'hi @alice and @moderators, cc @all @here, ignore mail@alice.com',
      ctx,
    );
    expect(parsed.map(m => [m.type, m.id ?? m.label])).toEqual([
      ['user', UUID1],
      ['role', UUID2],
      ['everyone', 'all'],
      ['here', 'here'],
    ]);

    const addendum = buildMentionAddendum(parsed);
    expect(addendum).toEqual({
      u: [UUID1],
      r: [UUID2],
      e: true,
      h: true,
    });

    expect(buildMentionAddendum([])).toBeNull();

    const encoded = encodeMentionAddendum(addendum!);
    const decoded = base64ToBytes(encoded);
    // Fixmap with 4 entries: 0x84
    expect(decoded[0]).toBe(0x84);
  });
});

describe('messageSanitizer & linkPreview', () => {
  it('enforces one-way embeds_suppressed ratchet and evaluates Layer 3 link preview', () => {
    const baseMsg = {
      id: UUID1,
      channel_id: UUID2,
      user_id: UUID3,
      username: 'alice',
      content: 'https://example.com',
      created_at: TS,
      updated_at: TS,
    };

    const ratcheted = applyEmbedSuppressionRatchet(
      { ...baseMsg, embeds_suppressed: false },
      { embeds_suppressed: true },
    );
    expect(ratcheted.embeds_suppressed).toBe(true);

    const unsuppressed = applyEmbedSuppressionRatchet(
      { ...baseMsg, embeds_suppressed: false },
      { embeds_suppressed: false },
    );
    expect(unsuppressed.embeds_suppressed).toBe(false);

    expect(
      evaluateMessageLinkPreview({
        message: { embeds_suppressed: true },
        hostname: 'example.com',
        policy: { ...DEFAULT_LINK_PREVIEW_POLICY, mode: 'allow_all' },
        isOnDemandUnlocked: true,
      }),
    ).toEqual({ kind: 'suppressed' });

    expect(
      evaluateMessageLinkPreview({
        message: { embeds_suppressed: false, status: 'delivered' },
        hostname: 'docs.example.com',
        policy: {
          mode: 'allow_exceptions',
          allowDomains: ['example.com'],
          denyDomains: [],
        },
        isOnDemandUnlocked: false,
      }),
    ).toEqual({ kind: 'auto' });

    expect(
      evaluateMessageLinkPreview({
        message: { embeds_suppressed: false },
        hostname: 'other.org',
        policy: DEFAULT_LINK_PREVIEW_POLICY,
        isOnDemandUnlocked: false,
      }),
    ).toEqual({ kind: 'prompt' });

    expect(
      evaluateMessageLinkPreview({
        message: { embeds_suppressed: false },
        hostname: 'other.org',
        policy: DEFAULT_LINK_PREVIEW_POLICY,
        isOnDemandUnlocked: true,
      }),
    ).toEqual({ kind: 'on-demand-loaded' });
  });

  it('normalizes domains, sanitizes policies, and strips tracking parameters', () => {
    expect(normalizeDomainEntry('*.Sub.Example.COM.')).toBe('sub.example.com');
    expect(normalizeDomainEntry('127.0.0.1')).toBeNull();
    expect(normalizeDomainEntry('co.uk')).toBeNull();

    const sanitized = sanitizeLinkPreviewPolicy({
      mode: 'invalid_mode',
      allowDomains: ['Example.COM', 'bad host', 123],
    });
    expect(sanitized.mode).toBe('deny_all');
    expect(sanitized.allowDomains).toEqual(['example.com']);

    expect(
      evaluateLinkPreviewPolicy('sub.example.com', {
        mode: 'deny_exceptions',
        allowDomains: [],
        denyDomains: ['example.com'],
      }),
    ).toBe('deny');

    expect(
      stripUrlTrackingParams('https://example.com/path?utm_source=x&fbclid=1&keep=yes'),
    ).toBe('https://example.com/path?keep=yes');

    const trusted = applyTrustDomainToPolicy(
      DEFAULT_LINK_PREVIEW_POLICY,
      'www.example.com',
    );
    expect(trusted).toEqual({
      domain: 'example.com',
      policy: {
        mode: 'allow_exceptions',
        allowDomains: ['example.com'],
        denyDomains: [],
        stripTrackingParams: true,
      },
    });
  });
});

describe('renderableMarkdown', () => {
  it('accepts valid UTF-8 with \\n\\t\\r and rejects oversized or control chars', () => {
    expect(isRenderableMarkdown(utf8Encode('# Heading\n\t- item\r\n'))).toBe(true);
    expect(
      isRenderableMarkdown(new Uint8Array(MAX_RENDERABLE_MD_BYTES).fill(0x61)),
    ).toBe(true);
    expect(
      isRenderableMarkdown(new Uint8Array(MAX_RENDERABLE_MD_BYTES + 1).fill(0x61)),
    ).toBe(false);
    expect(isRenderableMarkdown(utf8Encode('bad\x00null'))).toBe(false);
    expect(isRenderableMarkdown(utf8Encode('bad\x7fdel'))).toBe(false);
    expect(isRenderableMarkdown(new Uint8Array([0xff, 0xfe]))).toBe(false);
  });
});

describe('colorMath & schemeColors', () => {
  it('resolves all 4 prototype themes, JSON custom schemes, and falls back to concord', () => {
    expect(PROTOTYPE_THEME_NAMES).toEqual(['concord', 'leviathan', 'foxden', 'hacker']);
    for (const theme of PROTOTYPE_THEME_NAMES) {
      const resolved = resolvePresetColors(theme);
      expect(resolved.accentPrimary).toBe(SCHEME_ACCENTS[theme][0]);
      expect(resolved.accentSecondary).toBe(SCHEME_ACCENTS[theme][1]);
      expect(isValidHex(resolved.fill)).toBe(true);
    }

    const custom = resolveUserColors(
      JSON.stringify({ accent_primary: '#112233', accent_secondary: '#445566' }),
    );
    expect(custom.accentPrimary).toBe('#112233');
    expect(custom.accentSecondary).toBe('#445566');
    expect(custom.text).toBe('#ffffff');

    expect(resolveUserColors(JSON.stringify({ scheme: 'hacker' }))).toEqual(
      resolvePresetColors('hacker'),
    );
    expect(resolveUserColors('nonexistent-scheme')).toEqual(
      resolvePresetColors('concord'),
    );
    expect(resolveUserColors('{bad-json')).toEqual(resolvePresetColors('concord'));
    expect(identityInitialStyle(custom)).toEqual({
      backgroundColor: '#112233',
      color: '#ffffff',
    });

    expect(relativeLuminance('#000000')).toBe(0);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(pickReadableTextColor('#ffffff')).toBe('#0d0821');
    expect(deriveBrandPair('not-hex', '#000000').fill).toBe('#fa709a');
  });
});

describe('gifEnvelope, dm, dmThreadName, messagePreview, messageCharLimit, uuid, redactError', () => {
  it('handles gifEnvelope wrap and unwrap', () => {
    expect(unwrapGifEnvelope(wrapGifEnvelope('hi', 'wave-gif'))).toEqual({
      text: 'hi',
      gifSlug: 'wave-gif',
    });
    expect(unwrapGifEnvelope(wrapGifEnvelope('   ', 'wave-gif'))).toEqual({
      text: ' ',
      gifSlug: 'wave-gif',
    });
    expect(unwrapGifEnvelope('{plain text')).toEqual({ text: '{plain text' });
  });

  it('resolves dm peerName and dmThreadName', () => {
    const participants = [
      { userId: 'me', username: 'me_user' },
      { userId: 'p1', username: 'alice', displayName: 'Alice' },
    ];
    expect(peerName(participants, 'me')).toBe('Alice');
    expect(peerName([{ userId: 'me', username: 'me_user' }], 'me')).toBe('Unknown');

    expect(getThreadName(undefined, 'me')).toBe('Conversation');
    expect(
      getThreadName(
        { isPersonal: true, isGroup: false, name: null, participants },
        'me',
      ),
    ).toBe('Personal Thread');
    expect(
      getThreadName(
        { isPersonal: false, isGroup: true, name: 'Squad', participants },
        'me',
      ),
    ).toBe('Squad');
    expect(
      getThreadName(
        { isPersonal: false, isGroup: false, name: null, participants },
        'me',
      ),
    ).toBe('Alice');
  });

  it('strips bidi overrides in truncateSenderName and formats previews', () => {
    expect(truncateSenderName('A\u202Elice\u2066', 10)).toBe('Alice');
    expect(truncateSenderName('A\u202EB'.repeat(10), 5)).toBe('ABABA…');

    expect(
      formatCallEventPreview(
        { caller_user_id: 'me', started_at: TS, status: 'missed', duration_seconds: 0 },
        'me',
      ),
    ).toBe('Outbound call — no answer');

    expect(
      describeMessagePreview({
        attachments: [{ file_type: 'file', mime_type: 'text/plain ; charset=utf-8' }],
      }),
    ).toEqual({ kind: 'attachment', phrase: 'a Doc', suffix: 'Doc' });

    expect(formatMessagePreview({ gifSlug: 'hi' })).toBe('GIF');
    expect(formatMessagePreview({ content: '', fallback: 'Empty' })).toBe('Empty');
  });

  it('evaluates messageCharLimit counters and edit verdicts', () => {
    expect(isCounterVisible(74, 100)).toBe(false);
    expect(isCounterVisible(75, 100)).toBe(true);
    expect(getCounterLevel(94, 100)).toBe('normal');
    expect(getCounterLevel(95, 100)).toBe('warn');
    expect(getCounterLevel(101, 100)).toBe('error');
    expect(getCounterAnnouncement(100, 100)).toContain('100-character limit');
    expect(getOverLimitReason(1000)).toContain('1,000-character limit');

    expect(evaluateEdit('  updated  ', 'original', 20)).toEqual({
      trimmed: 'updated',
      length: 7,
      overLimit: false,
      canSave: true,
    });
    expect(evaluateEdit('   ', 'original', 20).canSave).toBe(false);
    expect(evaluateEdit('too long text', 'original', 5)).toMatchObject({
      overLimit: true,
      canSave: false,
    });
  });

  it('validates UUIDs and redacts errors safely', () => {
    expect(isValidUUID(UUID1)).toBe(true);
    expect(isValidUUID('not-a-uuid')).toBe(false);
    expect(assertValidUUID(UUID1, 'channel_id')).toBe(UUID1);
    expect(() => assertValidUUID('bad', 'channel_id')).toThrow(
      'channel_id is not a valid UUID',
    );

    const dirty = new Error('line1\nline2\r\u202Ebidi\u2028sep');
    dirty.name = 'Custom\nName';
    expect(errorMessage(dirty)).toBe('line1 line2  bidi sep');
    expect(errorName(dirty)).toBe('Custom Name');
    expect(errorMessage('not-an-error')).toBe('unknown_error');
    expect(errorName(null)).toBe('unknown');
  });

  it('covers messagePreview call/attachment/budget<=0, linkPreview helpers, schemeColors prototype keys, and colorMath invalid hex', () => {
    expect(truncateSenderName('Alice', 0)).toBe('');
    expect(truncateSenderName('Alice', -3)).toBe('');

    expect(
      formatCallEventPreview({ caller_user_id: 'me', started_at: TS, status: 'completed', duration_seconds: 10 }, 'me'),
    ).toBe('Outbound call answered');
    expect(
      formatCallEventPreview({ caller_user_id: 'other', started_at: TS, status: 'completed', duration_seconds: 10 }, 'me'),
    ).toBe('Inbound call answered');
    expect(
      formatCallEventPreview({ caller_user_id: 'other', started_at: TS, status: 'missed', duration_seconds: 0 }, 'me'),
    ).toBe('Inbound call missed');
    expect(
      formatCallEventPreview({ caller_user_id: 'other', started_at: TS, status: 'declined', duration_seconds: 0 }),
    ).toBe('Voice call declined');
    expect(
      formatCallEventPreview({ caller_user_id: 'other', started_at: TS, status: 'canceled', duration_seconds: 0 }),
    ).toBe('Voice call canceled');
    expect(
      formatCallEventPreview({ caller_user_id: 'other', started_at: TS, status: 'failed', duration_seconds: 0 }),
    ).toBe('Voice call failed');

    expect(describeMessagePreview({ attachmentType: 'photo' })).toMatchObject({ kind: 'attachment', suffix: 'Photo' });
    expect(describeMessagePreview({ attachmentType: 'animated' })).toMatchObject({ kind: 'attachment', suffix: 'GIF' });
    expect(describeMessagePreview({ attachmentType: 'video' })).toMatchObject({ kind: 'attachment', suffix: 'Video' });
    expect(describeMessagePreview({ attachmentType: 'audio' })).toMatchObject({ kind: 'attachment', suffix: 'Audio' });
    expect(describeMessagePreview({ attachmentType: 'file', attachmentMime: 'application/octet-stream' })).toMatchObject({ kind: 'attachment', suffix: 'File' });
    expect(describeMessagePreview({ content: 'caption', attachmentType: 'photo' })).toMatchObject({ kind: 'text', text: 'caption', suffix: 'Photo' });

    expect(isIpLiteralHost('127.0.0.1')).toBe(true);
    expect(isIpLiteralHost('[::1]')).toBe(true);
    expect(isIpLiteralHost('example.com')).toBe(false);
    expect(deriveTrustDomain('sub.example.com')).toBe('sub.example.com');
    expect(deriveTrustDomain('www.example.com')).toBe('example.com');
    expect(deriveTrustDomain('127.0.0.1')).toBeNull();
    expect(deriveCoarseAllowEmbeddedContent({ ...DEFAULT_LINK_PREVIEW_POLICY, mode: 'allow_all' })).toBe(true);
    expect(deriveCoarseAllowEmbeddedContent({ ...DEFAULT_LINK_PREVIEW_POLICY, mode: 'deny_all' })).toBe(false);
    expect(evaluateLinkPreviewPolicy('example.com', { mode: 'allow_all', allowDomains: [], denyDomains: [] })).toBe('allow');
    expect(evaluateLinkPreviewPolicy('example.com', { mode: 'deny_all', allowDomains: [], denyDomains: [] })).toBe('deny');
    expect(stripUrlTrackingParams('not-a-url')).toBe('not-a-url');
    expect(normalizeDomainEntry('')).toBeNull();

    expect(resolvePresetColors('constructor')).toEqual(resolvePresetColors('concord'));
    expect(resolveUserColors('toString')).toEqual(resolvePresetColors('concord'));
    expect(resolveUserColors(JSON.stringify({ scheme: 'toString' }))).toEqual(resolvePresetColors('concord'));
    expect(resolveUserColors(JSON.stringify({ accent_primary: '#112233' })).accentSecondary).toBe('#112233');
    expect(resolveUserColors(JSON.stringify(['array']))).toEqual(resolvePresetColors('concord'));
    expect(identityInitialStyle(null)).toBeUndefined();
    expect(() => relativeLuminance('not-hex')).toThrow('Invalid hex color');
  });
});
