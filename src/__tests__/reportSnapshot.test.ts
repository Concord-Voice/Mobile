jest.mock('../ConcordCrypto', () => ({
  sha256Base64: jest.fn(async (text: string) => {
    const nodeCrypto = require('node:crypto');
    return nodeCrypto.createHash('sha256').update(text, 'utf8').digest('base64');
  }),
}));

import type { ConcordApi } from '../core/ConcordApi';
import { e2eeService } from '../e2ee/e2eeService';
import { captureInitiationSnapshot } from '../services/reporting/reportSnapshot';
import { useChatStore } from '../stores/chatStore';

const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const MSG_ID = '33333333-3333-4333-8333-333333333333';
const AUTHOR_ID = '44444444-4444-4444-8444-444444444444';

function makeApi(supported: boolean, e2eeRawRequest = jest.fn()): ConcordApi {
  return {
    isContentReportingSupported: jest.fn(() => supported),
    e2eeRawRequest,
  } as unknown as ConcordApi;
}

describe('captureInitiationSnapshot (Mobile)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useChatStore.getState().reset();
  });

  it('fails closed with zero network requests when capability is false', async () => {
    const req = jest.fn();
    const api = makeApi(false, req);
    const result = await captureInitiationSnapshot({
      api,
      contextType: 'channel',
      contextId: CHANNEL_ID,
    });
    expect(result).toEqual({
      ok: false,
      code: 'reporting_unsupported',
      message: 'Content reporting is not enabled on this server.',
    });
    expect(req).not.toHaveBeenCalled();
  });

  it('decrypts epoch 1 with decryptForChannelWithVersion, freezes snapshot, and skips system rows', async () => {
    const req = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      retryAfter: null,
      data: {
        messages: [
          {
            id: MSG_ID,
            user_id: AUTHOR_ID,
            display_name: 'Alice',
            content: 'cipher-v1',
            created_at: '2026-12-29T12:00:00.500Z',
            key_version: 1,
          },
          {
            id: '55555555-5555-4555-8555-555555555555',
            user_id: AUTHOR_ID,
            content: 'sys',
            created_at: '2026-12-29T12:01:00Z',
            message_type: 'system',
          },
        ],
      },
    });
    const decryptVersionSpy = jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValue('original abusive text');

    const api = makeApi(true, req);
    const result = await captureInitiationSnapshot({
      api,
      contextType: 'channel',
      contextId: CHANNEL_ID,
      initialMessageId: MSG_ID.toUpperCase(),
    });

    expect(req).toHaveBeenCalledWith(
      'GET',
      `/channels/${CHANNEL_ID}/messages?limit=25`,
      undefined,
      { signal: undefined },
    );
    expect(decryptVersionSpy).toHaveBeenCalledWith(CHANNEL_ID, 'cipher-v1', 1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.skippedCount).toBe(1);
    expect(result.preselectedIds).toEqual([MSG_ID]);
    expect(result.initialMessageMissing).toBe(false);
    expect(Object.isFrozen(result.items[0])).toBe(true);
    expect(result.items[0].plaintext).toBe('original abusive text');
  });

  it('uses DM endpoint, handles null payloads/rows, and flags missing initialMessageId', async () => {
    const req = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500, retryAfter: null, data: {} })
      .mockResolvedValueOnce({ ok: true, status: 200, retryAfter: null, data: null })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        retryAfter: null,
        data: {
          messages: [
            null,
            {
              id: MSG_ID,
              user_id: AUTHOR_ID,
              username: 'bob',
              content: 'cipher-v2',
              key_version: 2,
              created_at: '2026-12-29T12:00:00Z',
            },
            {
              id: '66666666-6666-4666-8666-666666666666',
              user_id: AUTHOR_ID,
              content: 'missing-epoch',
              created_at: '2026-12-29T12:01:00Z',
            },
          ],
        },
      });
    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValueOnce('versioned text');

    const api = makeApi(true, req);
    expect(
      (await captureInitiationSnapshot({ api, contextType: 'dm', contextId: CHANNEL_ID })).ok,
    ).toBe(false);
    expect(req).toHaveBeenCalledWith(
      'GET',
      `/dm/conversations/${CHANNEL_ID}/messages?limit=25`,
      undefined,
      { signal: undefined },
    );

    expect(
      (await captureInitiationSnapshot({ api, contextType: 'channel', contextId: CHANNEL_ID })).ok,
    ).toBe(false);

    const res = await captureInitiationSnapshot({
      api,
      contextType: 'channel',
      contextId: CHANNEL_ID,
      initialMessageId: '99999999-9999-4999-9999-999999999999',
      limit: 3,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.items).toHaveLength(1);
    expect(res.items[0].authorLabel).toBe('bob');
    expect(res.items[0].keyVersion).toBe(2);
    expect(res.skippedCount).toBe(2);
    expect(res.initialMessageMissing).toBe(true);
  });
});
