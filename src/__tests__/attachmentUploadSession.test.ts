import {
  disposeAttachmentUpload,
  encryptAttachmentChunk,
  type KeyHandle,
  prepareAttachmentUpload,
  resetAttachmentUpload,
  uploadAttachmentChunk,
} from '../ConcordCrypto';
import type { ConcordApi, RawApiResponse } from '../core/ConcordApi';
import { uploadAttachmentChunked } from '../e2ee/attachmentUploadSession';

jest.mock('../ConcordCrypto', () => ({
  prepareAttachmentUpload: jest.fn(async () => ({
    uploadId: '11111111-1111-4111-8111-111111111111',
    envelopeVersion: 3,
    plaintextBytes: 9_000_000,
    ciphertextBytes: 9_000_084,
    chunkSize: 8_388_608,
    totalChunks: 2,
  })),
  encryptAttachmentChunk: jest.fn(async (_u: string, idx: number) => ({
    partId: `22222222-2222-4222-8222-22222222222${idx}`,
    byteLength: 4_000_000,
  })),
  uploadAttachmentChunk: jest.fn(async () => ({
    status: 200,
    body: '{}',
    retryAfter: null,
  })),
  resetAttachmentUpload: jest.fn(async () => {}),
  disposeAttachmentUpload: jest.fn(async () => {}),
}));

const SESSION_ID = 'A'.repeat(43);
const CHANNEL_KEY = '33333333-3333-4333-8333-333333333333' as KeyHandle;

function makeApi(
  rawImpl: (method: string, path: string, body?: unknown) => Promise<RawApiResponse>,
) {
  return {
    apiBase: 'https://chat.example.test/api/v1',
    e2eeRawRequest: jest.fn(rawImpl),
    attachmentUploadHeaders: jest.fn(async () => ({
      Authorization: 'Bearer tok',
      'Content-Type': 'application/octet-stream',
    })),
  } as unknown as ConcordApi;
}

describe('attachmentUploadSession', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('streams chunks, calls assertKeyCurrent before each PUT, commits, and disposes', async () => {
    const order: string[] = [];
    (encryptAttachmentChunk as jest.Mock).mockImplementation(async (_u: string, idx: number) => {
      order.push(`enc:${idx}`);
      return { partId: `part-${idx}`, byteLength: 100 };
    });
    (uploadAttachmentChunk as jest.Mock).mockImplementation(async (_u: string, p: string) => {
      order.push(`put:${p}`);
      return { status: 200, body: '{}', retryAfter: null };
    });

    const api = makeApi(async (method, path) => {
      if (method === 'POST' && path === '/media/upload/attachment/session') {
        return { status: 201, ok: true, retryAfter: null, data: { session_id: SESSION_ID } };
      }
      return {
        status: 200,
        ok: true,
        retryAfter: null,
        data: { file_id: 'f1', storage_key: 'sk1', file_type: 'image', file_size: 9_000_000 },
      };
    });

    const opened: string[] = [];
    const closed: string[] = [];
    const committed: number[] = [];
    const out = await uploadAttachmentChunked(
      api,
      'file:///tmp/photo.bin',
      CHANNEL_KEY,
      {
        conversationId: 'dm-1',
        keyVersion: 2,
        fileType: 'image',
        mimeType: 'image/png',
        envelopeVersion: 3,
      },
      new AbortController().signal,
      {
        onChunkCommitted: idx => committed.push(idx),
        onSessionOpened: id => opened.push(id),
        onSessionClosed: id => closed.push(id),
        assertKeyCurrent: () => order.push('assert'),
      },
    );

    expect(out.file_id).toBe('f1');
    expect(prepareAttachmentUpload).toHaveBeenCalled();
    expect(opened).toEqual([SESSION_ID]);
    expect(closed).toEqual([SESSION_ID]);
    expect(committed).toEqual([0, 1]);
    expect(order).toEqual([
      'enc:0',
      'assert',
      'assert',
      'put:part-0',
      'enc:1',
      'assert',
      'assert',
      'put:part-1',
    ]);
    expect(disposeAttachmentUpload).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid server session_id and always disposes native upload', async () => {
    const api = makeApi(async () => ({
      status: 201,
      ok: true,
      retryAfter: null,
      data: { session_id: '../evil' },
    }));
    await expect(
      uploadAttachmentChunked(
        api,
        'file:///tmp/a.bin',
        CHANNEL_KEY,
        {
          channelId: 'c1',
          keyVersion: 1,
          fileType: 'file',
          mimeType: 'application/octet-stream',
          envelopeVersion: 3,
        },
        new AbortController().signal,
        { onChunkCommitted: () => {}, assertKeyCurrent: () => {} },
      ),
    ).rejects.toThrow('usable upload session id');
    expect(disposeAttachmentUpload).toHaveBeenCalledTimes(1);
  });

  it('restarts once with resetAttachmentUpload on 410 expiry', async () => {
    let sessions = 0;
    let chunk0Attempts = 0;
    (uploadAttachmentChunk as jest.Mock).mockImplementation(async (_u: string, _p: string, url: string) => {
      if (url.endsWith('/chunk/0') && chunk0Attempts++ === 0) {
        return { status: 410, body: '', retryAfter: null };
      }
      return { status: 200, body: '{}', retryAfter: null };
    });
    const api = makeApi(async (_m, path) => {
      if (path === '/media/upload/attachment/session') {
        sessions += 1;
        return {
          status: 201,
          ok: true,
          retryAfter: null,
          data: { session_id: sessions === 1 ? 'A'.repeat(43) : 'B'.repeat(43) },
        };
      }
      return {
        status: 200,
        ok: true,
        retryAfter: null,
        data: { file_id: 'f2', storage_key: 'sk2', file_type: 'file', file_size: 1 },
      };
    });

    const out = await uploadAttachmentChunked(
      api,
      'file:///tmp/a.bin',
      CHANNEL_KEY,
      {
        channelId: 'c1',
        keyVersion: 1,
        fileType: 'file',
        mimeType: 'application/octet-stream',
        envelopeVersion: 3,
      },
      new AbortController().signal,
      { onChunkCommitted: () => {}, assertKeyCurrent: () => {} },
    );
    expect(out.file_id).toBe('f2');
    expect(resetAttachmentUpload).toHaveBeenCalledTimes(1);
    expect(disposeAttachmentUpload).toHaveBeenCalledTimes(1);
  });

  it('repairs missing chunks on 409 commit and rejects hostile missing indices', async () => {
    let commitCalls = 0;
    const api = makeApi(async (_m, path) => {
      if (path === '/media/upload/attachment/session') {
        return { status: 201, ok: true, retryAfter: null, data: { session_id: SESSION_ID } };
      }
      if (path.endsWith('/commit')) {
        commitCalls += 1;
        if (commitCalls === 1) {
          return { status: 409, ok: false, retryAfter: null, data: { missing: [1] } };
        }
        return {
          status: 200,
          ok: true,
          retryAfter: null,
          data: { file_id: 'f3', storage_key: 'sk3', file_type: 'file', file_size: 1 },
        };
      }
      return { status: 200, ok: true, retryAfter: null, data: {} };
    });

    const out = await uploadAttachmentChunked(
      api,
      'file:///tmp/a.bin',
      CHANNEL_KEY,
      {
        channelId: 'c1',
        keyVersion: 1,
        fileType: 'file',
        mimeType: 'application/octet-stream',
        envelopeVersion: 3,
      },
      new AbortController().signal,
      { onChunkCommitted: () => {}, assertKeyCurrent: () => {} },
    );
    expect(out.file_id).toBe('f3');
    expect(commitCalls).toBe(2);
    expect(encryptAttachmentChunk).toHaveBeenCalledTimes(3);

    const badApi = makeApi(async (method, path) => {
      if (path === '/media/upload/attachment/session') {
        return { status: 201, ok: true, retryAfter: null, data: { session_id: SESSION_ID } };
      }
      if (path.endsWith('/commit')) {
        return {
          status: 409,
          ok: false,
          retryAfter: null,
          data: { missing: ['../../users/me', 99] },
        };
      }
      if (method === 'DELETE') return { status: 200, ok: true, retryAfter: null, data: {} };
      return { status: 200, ok: true, retryAfter: null, data: {} };
    });
    await expect(
      uploadAttachmentChunked(
        badApi,
        'file:///tmp/a.bin',
        CHANNEL_KEY,
        {
          channelId: 'c1',
          keyVersion: 1,
          fileType: 'file',
          mimeType: 'application/octet-stream',
          envelopeVersion: 3,
        },
        new AbortController().signal,
        { onChunkCommitted: () => {}, assertKeyCurrent: () => {} },
      ),
    ).rejects.toThrow('not valid chunk indices');
    expect(badApi.e2eeRawRequest).toHaveBeenCalledWith(
      'DELETE',
      `/media/upload/attachment/session/${SESSION_ID}`,
    );
  });
});
