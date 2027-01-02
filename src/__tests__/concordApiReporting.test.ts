import { ConcordApi } from '../core/ConcordApi';

const ORIGIN = 'https://concord.example.test';
const MACHINE_ID = 'machine-1';

type FetchImpl = typeof fetch;

function makeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
  } as unknown as Response;
}

describe('ConcordApi content reporting capability & multipart helper', () => {
  it('parses contentReportingSupported fail-closed (true, false, missing, 404)', async () => {
    const fetchTrue = jest
      .fn()
      .mockResolvedValueOnce(
        makeResponse(200, {
          features: { collectionPagesV1: true, contentReportingSupported: true },
        }),
      );
    const apiTrue = new ConcordApi(ORIGIN, MACHINE_ID, fetchTrue as unknown as FetchImpl);
    expect(apiTrue.isContentReportingSupported()).toBe(false);
    expect(await apiTrue.refreshReportingCapability()).toBe(true);
    expect(apiTrue.isContentReportingSupported()).toBe(true);

    const fetch404 = jest.fn().mockResolvedValueOnce(makeResponse(404, {}));
    const api404 = new ConcordApi(ORIGIN, MACHINE_ID, fetch404 as unknown as FetchImpl);
    expect(await api404.refreshReportingCapability()).toBe(false);
    expect(api404.isContentReportingSupported()).toBe(false);

    const fetchErr = jest.fn().mockRejectedValueOnce(new Error('offline'));
    const apiErr = new ConcordApi(ORIGIN, MACHINE_ID, fetchErr as unknown as FetchImpl);
    expect(await apiErr.refreshReportingCapability()).toBe(false);
  });

  it('sends multipart POST without forcing application/json Content-Type', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce(
      makeResponse(201, { object_id: 'obj-1', sha256: 'a'.repeat(64) }),
    );
    const api = new ConcordApi(ORIGIN, MACHINE_ID, fetchMock as unknown as FetchImpl);
    const form = new FormData();
    form.append('file', 'data');

    const res = await api.e2eeRawMultipartRequest('/reports/screenshots', form);
    expect(res.ok).toBe(true);
    expect(res.status).toBe(201);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBeUndefined();
    expect(headers.Accept).toBe('application/json');
  });
});
