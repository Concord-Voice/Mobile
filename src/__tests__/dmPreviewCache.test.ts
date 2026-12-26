import { e2eeService } from '../e2ee/e2eeService';
import { E2EEKeyUnavailableError } from '../protocol/e2eeErrors';
import { DmPreviewCache } from '../services/dmPreviewCache';
import type { DMLastMessage } from '../stores/dmStore';

function makeMessage(overrides: Partial<DMLastMessage> = {}): DMLastMessage {
  return {
    content: 'cipher-1',
    userId: 'u-2',
    createdAt: '2026-01-01T00:00:00.000Z',
    keyVersion: 2,
    ...overrides,
  };
}

function flush(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

describe('DmPreviewCache', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('transitions pending -> ready using exact keyVersion and emits updates', async () => {
    const cache = new DmPreviewCache();
    const events: number[] = [];
    const unsub = cache.subscribe(() => events.push(events.length + 1));

    const decryptSpy = jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValue('hello world');
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });

    const msg = makeMessage();
    expect(cache.get('c1', msg)).toBeUndefined();

    cache.request('c1', msg);
    expect(cache.get('c1', msg)).toEqual({ state: 'pending' });
    // Duplicate request while pending is a no-op.
    cache.request('c1', msg);
    expect(decryptSpy).toHaveBeenCalledTimes(1);
    expect(decryptSpy).toHaveBeenCalledWith('c1', 'cipher-1', 2, undefined);

    await flush();
    expect(cache.get('c1', msg)).toEqual({
      state: 'ready',
      plaintext: 'hello world',
    });
    expect(events.length).toBeGreaterThanOrEqual(2);
    unsub();
  });

  it('separates entries by keyVersion so rotated epochs never reuse stale plaintext', async () => {
    const cache = new DmPreviewCache();
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    const decryptSpy = jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValueOnce('old')
      .mockResolvedValueOnce('new');

    const v1 = makeMessage({ keyVersion: 1 });
    const v2 = makeMessage({ keyVersion: 2 });
    cache.request('c1', v1);
    await flush();
    cache.request('c1', v2);
    await flush();

    expect(decryptSpy).toHaveBeenCalledTimes(2);
    expect(cache.get('c1', v1)).toEqual({ state: 'ready', plaintext: 'old' });
    expect(cache.get('c1', v2)).toEqual({ state: 'ready', plaintext: 'new' });
  });

  it('does not latch failed on pending key error and allows retry', async () => {
    const cache = new DmPreviewCache();
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    const decryptSpy = jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockRejectedValueOnce(new E2EEKeyUnavailableError('NO_KEY_YET', true))
      .mockResolvedValueOnce('recovered');

    const msg = makeMessage({ keyVersion: 1 });
    cache.request('c1', msg);
    await flush();
    expect(cache.get('c1', msg)).toBeUndefined();

    cache.request('c1', msg);
    await flush();
    expect(decryptSpy).toHaveBeenCalledTimes(2);
    expect(cache.get('c1', msg)).toEqual({
      state: 'ready',
      plaintext: 'recovered',
    });
  });

  it('latches failed on non-pending decryption error', async () => {
    const cache = new DmPreviewCache();
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockRejectedValue(new Error('bad cipher'));

    const msg = makeMessage();
    cache.request('c1', msg);
    await flush();
    expect(cache.get('c1', msg)).toEqual({ state: 'failed' });
  });

  it('drops late decrypt result after forget() or clear()', async () => {
    const cache = new DmPreviewCache();
    let resolveDecrypt: ((v: string) => void) | undefined;
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    jest.spyOn(e2eeService, 'decryptForChannelWithVersion').mockReturnValue(
      new Promise(resolve => {
        resolveDecrypt = resolve;
      }),
    );

    const msg = makeMessage();
    cache.request('c1', msg);
    cache.forget('c1');
    resolveDecrypt?.('late secret');
    await flush();
    expect(cache.get('c1', msg)).toBeUndefined();

    cache.request('c1', msg);
    cache.clear();
    expect(cache.get('c1', msg)).toBeUndefined();
  });

  it('drops result when operation guard throws after revocation', async () => {
    const cache = new DmPreviewCache();
    let revoked = false;
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({
        assertCurrent: () => {
          if (revoked) throw new Error('revoked');
        },
      });
    let resolveDecrypt: ((v: string) => void) | undefined;
    jest.spyOn(e2eeService, 'decryptForChannelWithVersion').mockReturnValue(
      new Promise(resolve => {
        resolveDecrypt = resolve;
      }),
    );

    const msg = makeMessage();
    cache.request('c1', msg);
    revoked = true;
    resolveDecrypt?.('stale');
    await flush();
    expect(cache.get('c1', msg)).toBeUndefined();
  });

  it('ignores null, empty, or pre-decrypted messages', () => {
    const cache = new DmPreviewCache();
    const decryptSpy = jest.spyOn(e2eeService, 'decryptForChannelWithVersion');
    cache.request('c1', null);
    cache.request('c1', makeMessage({ content: '' }));
    cache.request('c1', makeMessage({ plaintextPreview: 'already plain' }));
    expect(decryptSpy).not.toHaveBeenCalled();
    expect(cache.get('c1', null)).toBeUndefined();
  });

  it('emits on forget() after pending key error and fences stale decrypt on immediate re-request', async () => {
    const cache = new DmPreviewCache();
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockRejectedValueOnce(new E2EEKeyUnavailableError('NO_KEY_YET', true));

    const msg = makeMessage({ keyVersion: 1 });
    cache.request('c1', msg);
    await flush();

    const listener = jest.fn();
    cache.subscribe(listener);
    const vBefore = cache.getInvalidationVersion();
    cache.forget('c1');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(cache.getInvalidationVersion()).toBe(vBefore + 1);

    let resolveFirst: ((v: string) => void) | undefined;
    let resolveSecond: ((v: string) => void) | undefined;
    jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockReturnValueOnce(
        new Promise(resolve => {
          resolveFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise(resolve => {
          resolveSecond = resolve;
        }),
      );

    cache.request('c1', msg);
    cache.forget('c1');
    cache.request('c1', msg);
    resolveFirst?.('stale');
    await flush();
    expect(cache.get('c1', msg)).toEqual({ state: 'pending' });

    resolveSecond?.('fresh');
    await flush();
    expect(cache.get('c1', msg)).toEqual({ state: 'ready', plaintext: 'fresh' });
  });

  it('skips m1: previews without v1Context and forwards v1Context when supplied', async () => {
    const cache = new DmPreviewCache();
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: () => {} });
    const decryptSpy = jest
      .spyOn(e2eeService, 'decryptForChannelWithVersion')
      .mockResolvedValue('v1 plain');

    const v1Msg = makeMessage({ content: 'm1:payload', keyVersion: 2 });
    cache.request('c1', v1Msg);
    expect(decryptSpy).not.toHaveBeenCalled();
    expect(cache.get('c1', v1Msg)).toBeUndefined();

    const ctx = {
      realm: 'r1',
      scope: 'dm' as const,
      scopeId: 'c1',
      messageId: 'm1',
      senderId: 'u-2',
      keyEpoch: 2,
      contentKind: 'message-body' as const,
    };
    cache.request('c1', v1Msg, ctx);
    await flush();
    expect(decryptSpy).toHaveBeenCalledWith('c1', 'm1:payload', 2, ctx);
    expect(cache.get('c1', v1Msg)).toEqual({
      state: 'ready',
      plaintext: 'v1 plain',
    });
  });
});
