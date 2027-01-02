import { z } from '../protocol/initZod';
import {
  AUDIO_QUALITY_TIERS,
  type AudioQualityTier,
} from '../protocol/audioQualityTiers';
import {
  calculateFecBitrate,
  FEC_MAX_HEADROOM_PERCENT,
} from '../protocol/fecHeadroom';
import {
  computeRemoteVideoLayerRequest,
  maxPressureSteps,
  stepDownLayerRequest,
  type RemoteVideoRenderState,
} from '../protocol/remoteVideoLayerPolicy';
import { scrubZodIssues, WebSocketEventSchema } from '../protocol/wsEvents';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const UUID3 = '33333333-3333-4333-8333-333333333333';
const TS = '2026-12-25T09:00:00Z';

describe('initZod', () => {
  it('configures Zod 4 in jitless mode for Hermes compatibility', () => {
    expect(z.config().jitless).toBe(true);
  });
});

describe('WebSocketEventSchema', () => {
  it.each([
    ['connected', { type: 'connected', data: { client_id: UUID1, user_id: UUID2 } }],
    ['connection_ready', { type: 'connection_ready', data: {} }],
    ['heartbeat_ack', { type: 'heartbeat_ack', data: {} }],
    ['auth_renew_result (ok)', { type: 'auth_renew_result', data: { ok: true } }],
    ['auth_renew_result (rejected)', { type: 'auth_renew_result', data: { ok: false } }],
    [
      'channel_permissions_updated',
      {
        type: 'channel_permissions_updated',
        data: { server_id: UUID1, channel_ids: [UUID2] },
      },
    ],
    [
      'ownership_transferred',
      {
        type: 'ownership_transferred',
        data: { server_id: UUID1, old_owner_id: UUID2, new_owner_id: UUID3 },
      },
    ],
    [
      'ownership_transfer_reversed',
      {
        type: 'ownership_transfer_reversed',
        data: { server_id: UUID1, owner_id: UUID2 },
      },
    ],
  ])('parses valid envelope event: %s', (_label, payload) => {
    const result = WebSocketEventSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });

  it.each([
    [
      'message',
      {
        type: 'message',
        data: {
          id: UUID1,
          channel_id: UUID2,
          user_id: UUID3,
          username: 'alice',
          content: 'ciphertext-blob',
          key_version: 2,
          created_at: TS,
          updated_at: TS,
        },
      },
    ],
    [
      'dm_message',
      {
        type: 'dm_message',
        data: {
          conversation_id: UUID1,
          id: UUID2,
          user_id: UUID3,
          username: 'bob',
          avatar_url: '/api/v1/media/avatar.png',
          content: 'dm-cipher',
          key_version: 1,
          created_at: TS,
        },
      },
    ],
    [
      'dm_message_ack',
      {
        type: 'dm_message_ack',
        data: {
          nonce: 'nonce-dm-1',
          id: UUID1,
          conversation_id: UUID2,
          created_at: TS,
        },
      },
    ],
    [
      'message_ack',
      {
        type: 'message_ack',
        data: {
          id: UUID1,
          channel_id: UUID2,
          nonce: 'nonce-ch-1',
          created_at: TS,
        },
      },
    ],
    [
      'error (ws_rate_limited)',
      {
        type: 'error',
        data: {
          code: 'ws_rate_limited',
          event_class: 'content',
          retry_after_ms: 1500,
          nonce: 'nonce-1',
          channel_id: UUID1,
        },
      },
    ],
    [
      'error (message_storage_capacity)',
      {
        type: 'error',
        data: {
          code: 'message_storage_capacity',
          nonce: 'nonce-2',
          conversation_id: UUID2,
        },
      },
    ],
    [
      'key_needed (server channel)',
      {
        type: 'key_needed',
        data: {
          server_id: UUID1,
          user_id: UUID2,
          channel_ids: [UUID3],
        },
      },
    ],
    [
      'key_needed (DM)',
      {
        type: 'key_needed',
        data: {
          user_id: UUID2,
          channel_ids: [UUID3],
        },
      },
    ],
    [
      'presence',
      {
        type: 'presence',
        data: {
          user_id: UUID1,
          status: 'dnd',
          timestamp: 1735117200,
        },
      },
    ],
    [
      'rich_presence_update',
      {
        type: 'rich_presence_update',
        data: {
          user_id: UUID1,
          updated_at: 1735117200,
          category: 'custom_text',
          payload: { text: 'In voice chat', emoji: '🎙️' },
        },
      },
    ],
    [
      'role_created',
      {
        type: 'role_created',
        data: {
          server_id: UUID1,
          role: {
            id: UUID2,
            server_id: UUID1,
            name: 'Moderator',
            position: 2,
            permissions: '65536',
            is_default: false,
            is_managed: false,
            mentionable: true,
            display_separately: false,
            created_at: TS,
            updated_at: TS,
          },
        },
      },
    ],
    [
      'server_permissions_changed',
      {
        type: 'server_permissions_changed',
        data: { server_id: UUID1 },
      },
    ],
    [
      'permissions_changed',
      {
        type: 'permissions_changed',
        data: {},
      },
    ],
    [
      'voice_roster_snapshot',
      {
        type: 'voice_roster_snapshot',
        data: {
          snapshot_ts_us: 1000000,
          server_channels: {
            [UUID1]: {
              server_id: UUID2,
              participants: [
                {
                  user_id: UUID3,
                  username: 'carol',
                  is_muted: false,
                  is_deafened: false,
                  is_video_on: false,
                  is_screen_sharing: false,
                  server_muted: false,
                  server_deafened: false,
                  joined_at: TS,
                  connection_state: 'connected',
                  event_ts_us: 999999,
                },
              ],
            },
          },
          dm_calls: {},
          self_soft_disconnect: null,
        },
      },
    ],
  ])('parses valid subscriber event: %s', (_label, payload) => {
    const result = WebSocketEventSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });

  it.each([
    null,
    undefined,
    'raw string',
    42,
    [],
    {},
    { type: 'unknown_event_type', data: {} },
    { type: 'connected', data: { client_id: 'not-a-uuid', user_id: UUID2 } },
    { type: 'heartbeat_ack', data: null },
    { type: 'auth_renew_result', data: { ok: 'yes' } },
    {
      type: 'error',
      data: { code: 'ws_rate_limited', event_class: 'content' },
    },
    {
      type: 'error',
      data: {
        code: 'ws_rate_limited',
        event_class: 'content',
        retry_after_ms: 99,
      },
    },
    {
      type: 'error',
      data: {
        code: 'ws_rate_limited',
        event_class: 'content',
        retry_after_ms: 30001,
      },
    },
    {
      type: 'error',
      data: {
        code: 'message_storage_capacity',
        channel_id: UUID1,
      },
    },
    {
      type: 'error',
      data: {
        code: 'message_storage_capacity',
        nonce: 'n-1',
        channel_id: UUID1,
        conversation_id: UUID2,
      },
    },
    {
      type: 'presence_snapshot',
      data: { online_user_ids: [], unexpected_field: true },
    },
  ])('fails closed on malformed or unknown frame (%#)', payload => {
    const result = WebSocketEventSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });

  it('enforces the 128-UTF-8-byte limit on CapacityRefusalNonce', () => {
    const ascii128 = 'a'.repeat(128);
    expect(
      WebSocketEventSchema.safeParse({
        type: 'error',
        data: {
          code: 'message_storage_capacity',
          nonce: ascii128,
          channel_id: UUID1,
        },
      }).success,
    ).toBe(true);

    const ascii129 = 'a'.repeat(129);
    expect(
      WebSocketEventSchema.safeParse({
        type: 'error',
        data: {
          code: 'message_storage_capacity',
          nonce: ascii129,
          channel_id: UUID1,
        },
      }).success,
    ).toBe(false);

    // 43 * 3 = 129 UTF-8 bytes even though string.length is 43 <= 128.
    const multibyte129 = '中'.repeat(43);
    expect(multibyte129.length).toBe(43);
    expect(
      WebSocketEventSchema.safeParse({
        type: 'error',
        data: {
          code: 'message_storage_capacity',
          nonce: multibyte129,
          channel_id: UUID1,
        },
      }).success,
    ).toBe(false);

    const multibyte126 = '中'.repeat(42);
    expect(
      WebSocketEventSchema.safeParse({
        type: 'error',
        data: {
          code: 'message_storage_capacity',
          nonce: multibyte126,
          channel_id: UUID1,
        },
      }).success,
    ).toBe(true);

    expect(
      WebSocketEventSchema.safeParse({
        type: 'error',
        data: {
          code: 'message_storage_capacity',
          nonce: '',
          channel_id: UUID1,
        },
      }).success,
    ).toBe(false);
  });
});

describe('scrubZodIssues', () => {
  it('returns deduplicated issue codes without echoing raw payload values', () => {
    const sentinels = [
      'SENSITIVE_DM_CONTENT_SECRET',
      'alice_private_handle',
      'https://private.example/avatar.png',
    ];
    const result = WebSocketEventSchema.safeParse({
      type: 'dm_message',
      data: {
        conversation_id: sentinels[0],
        user_id: sentinels[1],
        avatar_url: sentinels[2],
        key_version: -5,
      },
    });
    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    const scrubbed = scrubZodIssues(result.error.issues);
    expect(scrubbed.length).toBeGreaterThan(0);
    expect(new Set(scrubbed).size).toBe(scrubbed.length);
    const serialized = JSON.stringify(scrubbed);
    for (const sentinel of sentinels) {
      expect(serialized).not.toContain(sentinel);
    }
  });
});

describe('audioQualityTiers', () => {
  const orderedTiers: AudioQualityTier[] = [
    'minimum',
    'low',
    'moderate',
    'standard',
    'high',
    'hifi',
    'studio',
  ];

  it('defines all seven tiers with strictly increasing bitrates', () => {
    expect(Object.keys(AUDIO_QUALITY_TIERS)).toEqual(orderedTiers);
    let previousBitrate = 0;
    for (const tier of orderedTiers) {
      const cfg = AUDIO_QUALITY_TIERS[tier];
      expect(cfg.maxBitrate).toBeGreaterThan(previousBitrate);
      previousBitrate = cfg.maxBitrate;
      expect([10, 20, 40, 60]).toContain(cfg.preferredFrameSize);
    }
  });

  it('marks premium tiers and stereo tiers accurately', () => {
    expect(AUDIO_QUALITY_TIERS.standard.premium).toBe(false);
    expect(AUDIO_QUALITY_TIERS.high.premium).toBe(true);
    expect(AUDIO_QUALITY_TIERS.hifi.opusStereo).toBe(true);
    expect(AUDIO_QUALITY_TIERS.studio.opusStereo).toBe(true);
    expect(AUDIO_QUALITY_TIERS.moderate.opusStereo).toBe(false);
  });
});

describe('fecHeadroom', () => {
  it('returns base bitrate when headroom is disabled or packet loss is <= 0', () => {
    expect(calculateFecBitrate(10, 64_000, false)).toBe(64_000);
    expect(calculateFecBitrate(0, 64_000, true)).toBe(64_000);
    expect(calculateFecBitrate(-2, 64_000, true)).toBe(64_000);
  });

  it('applies tier-specific slope k and caps at FEC_MAX_HEADROOM_PERCENT', () => {
    expect(FEC_MAX_HEADROOM_PERCENT).toBe(50);
    // Low bitrate (< 64k): k = 4 -> 5% loss => +20%
    expect(calculateFecBitrate(5, 32_000, true)).toBe(38_400);
    // Mid bitrate (64k..127.9k): k = 2.5 -> 10% loss => +25%
    expect(calculateFecBitrate(10, 96_000, true)).toBe(120_000);
    // High bitrate (>= 128k): k = 1.5 -> 10% loss => +15%
    expect(calculateFecBitrate(10, 192_000, true)).toBe(220_800);
    // Capped at +50%
    expect(calculateFecBitrate(40, 96_000, true)).toBe(144_000);
  });
});

describe('remoteVideoLayerPolicy', () => {
  const baseState: RemoteVideoRenderState = {
    visible: true,
    cssWidth: 1920,
    cssHeight: 1080,
    devicePixelRatio: 1,
    role: 'focus',
    focusedWindow: true,
    pressureStepDown: false,
  };

  it('returns hidden zeroed layer when tile is not visible', () => {
    const req = computeRemoteVideoLayerRequest({ ...baseState, visible: false });
    expect(req).toEqual({ visible: false, spatialLayer: 0, temporalLayer: 0 });
    expect(maxPressureSteps(req)).toBe(0);
  });

  it('selects spatial and temporal layers based on pixel edge, DPR, role, and caps', () => {
    expect(computeRemoteVideoLayerRequest(baseState)).toEqual({
      visible: true,
      spatialLayer: 2,
      temporalLayer: 2,
    });
    expect(
      computeRemoteVideoLayerRequest({
        ...baseState,
        cssWidth: 400,
        cssHeight: 300,
        devicePixelRatio: 1,
      }),
    ).toEqual({ visible: true, spatialLayer: 0, temporalLayer: 1 });
    expect(
      computeRemoteVideoLayerRequest({
        ...baseState,
        cssWidth: 400,
        cssHeight: 300,
        devicePixelRatio: 2,
      }),
    ).toEqual({ visible: true, spatialLayer: 1, temporalLayer: 2 });
    // Invalid DPR falls back to 1
    expect(
      computeRemoteVideoLayerRequest({
        ...baseState,
        cssWidth: 400,
        cssHeight: 300,
        devicePixelRatio: Number.NaN,
      }),
    ).toEqual({ visible: true, spatialLayer: 0, temporalLayer: 1 });

    expect(
      computeRemoteVideoLayerRequest({ ...baseState, role: 'thumbnail' }),
    ).toEqual({ visible: true, spatialLayer: 0, temporalLayer: 1 });
    expect(
      computeRemoteVideoLayerRequest({ ...baseState, role: 'grid' }),
    ).toEqual({ visible: true, spatialLayer: 1, temporalLayer: 2 });
    expect(computeRemoteVideoLayerRequest(baseState, 1)).toEqual({
      visible: true,
      spatialLayer: 1,
      temporalLayer: 2,
    });
  });

  it('steps down on unfocused window, pressure, and explicit stepDownLayerRequest', () => {
    const unfocused = computeRemoteVideoLayerRequest({
      ...baseState,
      focusedWindow: false,
      pressureStepDown: true,
    });
    expect(unfocused).toEqual({
      visible: true,
      spatialLayer: 0,
      temporalLayer: 1,
    });

    const full = computeRemoteVideoLayerRequest(baseState);
    expect(maxPressureSteps(full)).toBe(2);
    expect(stepDownLayerRequest(full, 0)).toEqual(full);
    expect(stepDownLayerRequest(full, 1)).toEqual({
      visible: true,
      spatialLayer: 1,
      temporalLayer: 2,
    });
    expect(stepDownLayerRequest(full, 5)).toEqual({
      visible: true,
      spatialLayer: 0,
      temporalLayer: 1,
    });
    const hidden = { visible: false, spatialLayer: 0 as const, temporalLayer: 0 as const };
    expect(stepDownLayerRequest(hidden, 1)).toBe(hidden);
  });

  it('rejects lone UTF-16 surrogates in CapacityRefusalNonce without throwing', () => {
    const result = WebSocketEventSchema.safeParse({
      type: 'error',
      data: {
        code: 'message_storage_capacity',
        nonce: 'bad-\uD800-nonce',
        conversation_id: UUID1,
      },
    });
    expect(result.success).toBe(false);
  });

  it.each([
    [
      'channel_permissions_updated missing channel_ids',
      { type: 'channel_permissions_updated', data: { server_id: UUID1 } },
    ],
    [
      'channel_permissions_updated non-UUID server_id',
      { type: 'channel_permissions_updated', data: { server_id: 'not-a-uuid', channel_ids: [UUID2] } },
    ],
    [
      'channel_permissions_updated non-UUID channel_ids element',
      { type: 'channel_permissions_updated', data: { server_id: UUID1, channel_ids: ['bad'] } },
    ],
    [
      'ownership_transferred missing new_owner_id',
      { type: 'ownership_transferred', data: { server_id: UUID1, old_owner_id: UUID2 } },
    ],
    [
      'ownership_transferred non-UUID old_owner_id',
      {
        type: 'ownership_transferred',
        data: { server_id: UUID1, old_owner_id: 'bad', new_owner_id: UUID3 },
      },
    ],
    [
      'ownership_transfer_reversed missing owner_id',
      { type: 'ownership_transfer_reversed', data: { server_id: UUID1 } },
    ],
    [
      'ownership_transfer_reversed non-UUID server_id',
      { type: 'ownership_transfer_reversed', data: { server_id: 'bad', owner_id: UUID2 } },
    ],
  ])('rejects malformed RBAC/ownership payload: %s', (_label, payload) => {
    const result = WebSocketEventSchema.safeParse(payload);
    expect(result.success).toBe(false);
  });
});
