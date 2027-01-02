jest.mock('../ConcordCrypto', () => ({
  deleteAttachment: jest.fn(async () => undefined),
  randomId: jest.fn(async () => '11111111-2222-4333-8444-555555555555'),
  sha256Base64: jest.fn(async (text: string) => {
    const nodeCrypto = require('node:crypto');
    return nodeCrypto.createHash('sha256').update(text, 'utf8').digest('base64');
  }),
  signRsaPssSha256: jest.fn(async () => 'c2ln'),
}));

import { deleteAttachment, type KeyHandle, signRsaPssSha256 } from '../ConcordCrypto';
import type { ConcordApi } from '../core/ConcordApi';
import { e2eeService } from '../e2ee/e2eeService';
import {
  getMyReportingStatus,
  submitContentReport,
  uploadReportScreenshot,
} from '../services/reporting/contentReportService';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const TARGET_ID = '44444444-4444-4444-8444-444444444444';
const FAKE_HANDLE = 'handle-1' as KeyHandle;

function makeApi(
  supported: boolean,
  e2eeRawRequest = jest.fn(),
  e2eeRawMultipartRequest = jest.fn(),
): ConcordApi {
  return {
    authGeneration: 1,
    isContentReportingSupported: jest.fn(() => supported),
    e2eeRawRequest,
    e2eeRawMultipartRequest,
  } as unknown as ConcordApi;
}

describe('contentReportService (Mobile)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(e2eeService, 'getIdentityHandle').mockReturnValue(FAKE_HANDLE);
    jest.spyOn(e2eeService, 'captureTeardownEpoch').mockReturnValue(1);
    jest.spyOn(e2eeService, 'wasTornDownSince').mockReturnValue(false);
  });

  it('fails closed with zero network requests when capability is false', async () => {
    const req = jest.fn();
    const multipart = jest.fn();
    const api = makeApi(false, req, multipart);

    expect(await getMyReportingStatus(api)).toEqual({ ok: false, code: 'reporting_unsupported' });
    expect(
      await uploadReportScreenshot(api, {
        uri: 'file:///tmp/shot.png',
        name: 'shot.png',
        mimeType: 'image/png',
        size: 100,
      }),
    ).toEqual({ ok: false, code: 'reporting_unsupported' });
    expect(deleteAttachment).toHaveBeenCalledWith('file:///tmp/shot.png');
    expect(
      await submitContentReport(api, {
        reporterId: USER_ID,
        contextType: 'channel',
        contextId: CHANNEL_ID,
        category: 'harassment',
        description: 'test',
        selectedMessages: [],
        screenshotDigests: [],
      }),
    ).toEqual({ ok: false, code: 'reporting_unsupported' });
    expect(req).not.toHaveBeenCalled();
    expect(multipart).not.toHaveBeenCalled();
  });

  it('parses active, timeout, revoked, and error status responses', async () => {
    const req = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        retryAfter: null,
        data: { status: 'timeout', timeout_until: '2027-02-01T00:00:00Z' },
      })
      .mockResolvedValueOnce({ ok: true, status: 200, retryAfter: null, data: { status: 'revoked' } })
      .mockResolvedValueOnce({ ok: false, status: 503, retryAfter: null, data: {} });
    const api = makeApi(true, req);

    expect(await getMyReportingStatus(api)).toEqual({
      ok: true,
      status: 'timeout',
      timeoutUntil: '2027-02-01T00:00:00Z',
    });
    expect(await getMyReportingStatus(api)).toEqual({ ok: true, status: 'revoked' });
    expect(await getMyReportingStatus(api)).toEqual({ ok: false, code: 'unavailable' });
  });

  it('uploads valid screenshots, cleans up temp files in finally, and maps errors including null 403', async () => {
    const multipart = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        retryAfter: null,
        data: { object_id: CHANNEL_ID, sha256: 'a'.repeat(64) },
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        retryAfter: null,
        data: { error: 'reporting_suspended', timeout_until: '2027-02-01T00:00:00Z' },
      })
      .mockResolvedValueOnce({ ok: false, status: 403, retryAfter: null, data: null })
      .mockResolvedValueOnce({ ok: false, status: 429, retryAfter: null, data: {} })
      .mockResolvedValueOnce({ ok: false, status: 413, retryAfter: null, data: {} })
      .mockResolvedValueOnce({ ok: false, status: 400, retryAfter: null, data: {} });
    const api = makeApi(true, jest.fn(), multipart);
    const shot = {
      uri: 'file:///tmp/shot.png',
      name: 'shot.png',
      mimeType: 'image/png',
      size: 512,
    };

    expect(await uploadReportScreenshot(api, shot)).toEqual({
      ok: true,
      id: CHANNEL_ID,
      sha256: 'a'.repeat(64),
    });
    expect(await uploadReportScreenshot(api, shot)).toEqual({
      ok: false,
      code: 'reporting_suspended',
      timeoutUntil: '2027-02-01T00:00:00Z',
    });
    expect(await uploadReportScreenshot(api, shot)).toEqual({ ok: false, code: 'unavailable' });
    expect(await uploadReportScreenshot(api, shot)).toEqual({
      ok: false,
      code: 'screenshot_quota_exceeded',
    });
    expect(await uploadReportScreenshot(api, shot)).toEqual({ ok: false, code: 'request_too_large' });
    expect(await uploadReportScreenshot(api, shot)).toEqual({ ok: false, code: 'invalid_screenshot' });
    expect(deleteAttachment).toHaveBeenCalledTimes(6);

    expect(
      await uploadReportScreenshot(api, {
        ...shot,
        mimeType: 'text/plain',
      }),
    ).toEqual({ ok: false, code: 'invalid_screenshot' });
    expect(deleteAttachment).toHaveBeenCalledTimes(7);
  });

  it('signs report/v1 via native signRsaPssSha256, uses refreshOn401: false, and maps HTTP errors', async () => {
    const req = jest
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, retryAfter: null, data: { key_version: 3 } })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        retryAfter: null,
        data: { report_id: 'rep-1', status: 'submitted' },
      })
      .mockResolvedValueOnce({ ok: true, status: 200, retryAfter: null, data: { key_version: 3 } })
      .mockResolvedValueOnce({ ok: false, status: 409, retryAfter: null, data: {} })
      .mockResolvedValueOnce({ ok: true, status: 200, retryAfter: null, data: { key_version: 3 } })
      .mockResolvedValueOnce({ ok: false, status: 401, retryAfter: null, data: {} })
      .mockResolvedValueOnce({ ok: true, status: 200, retryAfter: null, data: { key_version: 3 } })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        retryAfter: null,
        data: { error: 'reporting_suspended' },
      });
    const api = makeApi(true, req);
    const input = {
      reporterId: USER_ID,
      contextType: 'channel' as const,
      contextId: CHANNEL_ID,
      targetUserId: TARGET_ID,
      category: 'harassment' as const,
      description: 'Targeted abuse',
      selectedMessages: [],
      screenshotDigests: [],
    };

    expect(await submitContentReport(api, input)).toEqual({
      ok: true,
      reportId: 'rep-1',
      status: 'submitted',
    });
    expect(signRsaPssSha256).toHaveBeenCalledTimes(1);
    expect(req).toHaveBeenNthCalledWith(
      2,
      'POST',
      '/reports',
      expect.objectContaining({ signature: 'c2ln', description: 'Targeted abuse' }),
      { refreshOn401: false },
    );

    expect(await submitContentReport(api, input)).toEqual({ ok: false, code: 'replayed_nonce' });
    expect(await submitContentReport(api, input)).toEqual({ ok: false, code: 'invalid_signature' });
    expect(await submitContentReport(api, input)).toEqual({
      ok: false,
      code: 'reporting_suspended',
      timeoutUntil: undefined,
    });
  });

  it('aborts submit if e2eeService tears down during key-version fetch', async () => {
    const req = jest
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, retryAfter: null, data: { key_version: 2 } });
    jest.spyOn(e2eeService, 'wasTornDownSince').mockReturnValue(true);
    const api = makeApi(true, req);

    const res = await submitContentReport(api, {
      reporterId: USER_ID,
      contextType: 'server',
      contextId: CHANNEL_ID,
      category: 'spam_automation',
      description: 'Spam',
      selectedMessages: [],
      screenshotDigests: [],
    });
    expect(res).toEqual({ ok: false, code: 'unavailable' });
    expect(signRsaPssSha256).not.toHaveBeenCalled();
  });
});
