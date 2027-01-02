import { Alert, NativeModules, Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ReactTestRenderer from 'react-test-renderer';
import {
  copyToClipboard,
  pickAttachment,
  type KeyHandle,
} from '../ConcordCrypto';
import type { ConcordApi } from '../core/ConcordApi';
import { DmSocket, type SocketLike } from '../core/DmSocket';
import type { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import { uploadAttachmentChunked, UploadAbortedError } from '../e2ee/attachmentUploadSession';
import { e2eeService } from '../e2ee/e2eeService';
import {
  classifyAttachmentFileType,
  uploadPickedAttachment,
} from '../services/attachmentUploadService';
import { sendChannelTextMessage } from '../services/channelService';
import { Conversation } from '../state/conversation';
import { isWebmMime } from '../ui/Chat';
import { MessageActionSheet } from '../ui/components/MessageActionSheet';
import {
  UploadProgressBar,
  useAttachmentUpload,
} from '../ui/components/useAttachmentUpload';

jest.mock('../e2ee/attachmentUploadSession', () => ({
  ...jest.requireActual('../e2ee/attachmentUploadSession'),
  uploadAttachmentChunked: jest.fn(),
}));

if (!NativeModules.ConcordCryptoModule) {
  NativeModules.ConcordCryptoModule = {};
}
const nativeMock = NativeModules.ConcordCryptoModule as {
  copyToClipboard: jest.Mock;
  pickAttachment: jest.Mock;
};

jest.setTimeout(15_000);

const CID = '11111111-1111-4111-8111-111111111111';
const FID = '22222222-2222-4222-8222-222222222222';
const MID = '33333333-3333-4333-8333-333333333333';
const KEY = 'key-handle-1' as KeyHandle;

function collectText(node: ReactTestRenderer.ReactTestInstance | string): string {
  if (typeof node === 'string') return node;
  return node.children.map(collectText).join(' ');
}

function allText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root.children.map(collectText).join(' ');
}

async function flushAsync(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
  });
}

let mounted: ReactTestRenderer.ReactTestRenderer | null = null;

beforeEach(() => {
  jest.clearAllMocks();
  nativeMock.copyToClipboard = jest.fn(async () => {});
  nativeMock.pickAttachment = jest.fn(async () => null);
});

afterEach(() => {
  if (mounted) {
    ReactTestRenderer.act(() => {
      mounted?.unmount();
    });
    mounted = null;
  }
  jest.restoreAllMocks();
});

describe('ConcordCrypto native clipboard and picker bridge', () => {
  it('defaults copyToClipboard to sensitive=true and forwards explicit false', async () => {
    await copyToClipboard('secret text');
    expect(nativeMock.copyToClipboard).toHaveBeenCalledWith('secret text', true);

    await copyToClipboard('public text', { sensitive: false });
    expect(nativeMock.copyToClipboard).toHaveBeenCalledWith('public text', false);
  });

  it('validates pickAttachment results and handles cancel', async () => {
    nativeMock.pickAttachment.mockResolvedValueOnce(null);
    expect(await pickAttachment('file')).toBeNull();

    nativeMock.pickAttachment.mockResolvedValueOnce({
      uri: 'file:///tmp/photo.png',
      name: 'photo.png',
      mimeType: 'image/png',
      size: 1234,
    });
    expect(await pickAttachment('media')).toEqual({
      uri: 'file:///tmp/photo.png',
      name: 'photo.png',
      mimeType: 'image/png',
      size: 1234,
    });

    nativeMock.pickAttachment.mockResolvedValueOnce({
      uri: '',
      name: 'bad',
      mimeType: 'image/png',
      size: -1,
    });
    await expect(pickAttachment('file')).rejects.toThrow(TypeError);
  });
});

describe('attachmentUploadService', () => {
  it('classifies MIME types accurately', () => {
    expect(classifyAttachmentFileType('image/png')).toBe('photo');
    expect(classifyAttachmentFileType('video/webm; codecs=vp9')).toBe('video');
    expect(classifyAttachmentFileType('AUDIO/MPEG')).toBe('audio');
    expect(classifyAttachmentFileType('application/pdf')).toBe('file');
  });

  it('delegates DM and channel uploads through uploadAttachmentChunked with epoch guard', async () => {
    const assertCurrent = jest.fn();
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent } as never);
    jest
      .spyOn(e2eeService, 'getChannelKeyMaterial')
      .mockResolvedValue({ channelKey: KEY, keyVersion: 3 });
    (uploadAttachmentChunked as jest.Mock).mockResolvedValue({
      file_id: FID,
      storage_key: 'k',
      file_type: 'image',
      file_size: 42,
    });

    const api = {} as ConcordApi;
    const onProgress = jest.fn();
    const ac = new AbortController();

    const dmRes = await uploadPickedAttachment(
      api,
      { kind: 'dm', id: CID },
      { uri: 'file:///tmp/a.png', name: 'a.png', mimeType: 'image/png', size: 42 },
      ac.signal,
      onProgress,
    );
    expect(dmRes.file_id).toBe(FID);
    expect(uploadAttachmentChunked).toHaveBeenCalledWith(
      api,
      'file:///tmp/a.png',
      KEY,
      expect.objectContaining({ conversationId: CID, keyVersion: 3, fileType: 'photo', envelopeVersion: 3 }),
      ac.signal,
      expect.objectContaining({ onChunkCommitted: onProgress, assertKeyCurrent: assertCurrent }),
    );

    await uploadPickedAttachment(
      api,
      { kind: 'channel', id: CID },
      { uri: 'file:///tmp/b.bin', name: 'b.bin', mimeType: '   ', size: 10 },
      ac.signal,
      onProgress,
    );
    expect(uploadAttachmentChunked).toHaveBeenLastCalledWith(
      api,
      'file:///tmp/b.bin',
      KEY,
      expect.objectContaining({ channelId: CID, mimeType: 'application/octet-stream', fileType: 'file' }),
      ac.signal,
      expect.any(Object),
    );
  });
});

describe('attachment_ids wire support', () => {
  it('forwards attachment_ids in DmSocket.send and channelService.sendChannelTextMessage', async () => {
    const sentFrames: Array<{ type: string; data: Record<string, unknown> }> = [];
    const fakeRaw: SocketLike = {
      send: (raw: string) => {
        const parsed = JSON.parse(raw) as { type: string; data: Record<string, unknown> };
        sentFrames.push(parsed);
        setImmediate(() => {
          fakeRaw.onmessage?.({
            data: JSON.stringify({
              type: 'dm_message_ack',
              data: { id: MID, nonce: parsed.data.nonce },
            }),
          });
        });
      },
      close: jest.fn(),
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
    };
    const dmSocket = Reflect.construct(DmSocket, [fakeRaw, 5000, {}]) as DmSocket;
    const ack = await dmSocket.send(CID, 'enc: ', 1, 'nonce-1', {
      attachmentIds: [FID],
      replyToId: MID,
    });
    expect(ack).toEqual({ id: MID, attachments: [] });
    expect(sentFrames[0].data.attachment_ids).toEqual([FID]);
    expect(sentFrames[0].data.reply_to_id).toBe(MID);

    jest
      .spyOn(e2eeService, 'encryptForChannelWithVersion')
      .mockResolvedValue({ ciphertext: 'enc: ', keyVersion: 2 });
    const fakeWs = {
      sendMessage: jest.fn(async () => MID),
    } as unknown as MobileWebSocketClient;
    await sendChannelTextMessage(fakeWs, CID, '', { attachmentIds: [FID] });
    expect(fakeWs.sendMessage).toHaveBeenCalledWith(
      CID,
      'enc: ',
      2,
      expect.any(String),
      { attachment_ids: [FID] },
    );
    expect(Conversation).toBeDefined();
  });
});

describe('MessageActionSheet Copy text & UploadProgressBar', () => {
  it('renders Copy text only for readable non-empty messages', async () => {
    const onCopy = jest.fn();
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <MessageActionSheet
          visible
          message={{ id: MID, userId: 'u1', sender: 'Bob', text: 'Copy me' }}
          isMine={false}
          onClose={() => {}}
          onReply={() => {}}
          onReact={() => {}}
          onOpenEmojiPicker={() => {}}
          onTogglePin={() => {}}
          onEdit={() => {}}
          onDelete={() => {}}
          onBlockUser={() => {}}
          onCopy={onCopy}
        />,
      );
    });
    mounted = tree;
    expect(allText(tree)).toContain('Copy text');
    const btn = tree.root.findByProps({ accessibilityLabel: 'Copy text' });
    await ReactTestRenderer.act(async () => {
      btn.props.onPress();
    });
    expect(onCopy).toHaveBeenCalledWith(expect.objectContaining({ text: 'Copy me' }));

    await ReactTestRenderer.act(async () => {
      tree.update(
        <MessageActionSheet
          visible
          message={{ id: MID, userId: 'u1', sender: 'Bob', text: 'Unreadable', unreadable: true }}
          isMine={false}
          onClose={() => {}}
          onReply={() => {}}
          onReact={() => {}}
          onOpenEmojiPicker={() => {}}
          onTogglePin={() => {}}
          onEdit={() => {}}
          onDelete={() => {}}
          onBlockUser={() => {}}
          onCopy={onCopy}
        />,
      );
    });
    expect(allText(tree)).not.toContain('Copy text');
  });

  it('runs useAttachmentUpload pick -> upload -> onUploaded and supports cancel', async () => {
    const onUploaded = jest.fn(async () => {});
    const onError = jest.fn();
    nativeMock.pickAttachment.mockResolvedValue({
      uri: 'file:///tmp/doc.pdf',
      name: 'doc.pdf',
      mimeType: 'application/pdf',
      size: 100,
    });
    jest
      .spyOn(e2eeService, 'createChannelOperationGuard')
      .mockReturnValue({ assertCurrent: jest.fn() } as never);
    jest
      .spyOn(e2eeService, 'getChannelKeyMaterial')
      .mockResolvedValue({ channelKey: KEY, keyVersion: 1 });
    (uploadAttachmentChunked as jest.Mock).mockImplementation(
      async (_api, _uri, _key, _ctx, _sig, cb) => {
        cb.onChunkCommitted(1, 2);
        return { file_id: FID, storage_key: 'k', file_type: 'file', file_size: 100 };
      },
    );
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find(b => b.text === 'File')?.onPress?.();
    });

    let hookRef!: ReturnType<typeof useAttachmentUpload>;
    function Harness() {
      const api = {} as ConcordApi;
      hookRef = useAttachmentUpload({
        api,
        scope: { kind: 'dm', id: CID },
        locked: false,
        onUploaded,
        onError,
      });
      return <UploadProgressBar progress={hookRef.progress} onCancel={hookRef.cancel} />;
    }

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <SafeAreaProvider
          initialMetrics={{
            frame: { x: 0, y: 0, width: 390, height: 844 },
            insets: { top: 44, left: 0, right: 0, bottom: 34 },
          }}
        >
          <Harness />
        </SafeAreaProvider>,
      );
    });
    mounted = tree;
    await ReactTestRenderer.act(async () => {
      hookRef.openPicker();
    });
    await flushAsync();
    expect(alertSpy).toHaveBeenCalled();
    expect(onUploaded).toHaveBeenCalledWith({
      id: FID,
      fileType: 'file',
      fileSize: 100,
      mimeType: 'application/pdf',
    });
    expect(onError).not.toHaveBeenCalled();

    // Error path surfaces safe error via onError
    (uploadAttachmentChunked as jest.Mock).mockRejectedValueOnce(new Error('network down'));
    await ReactTestRenderer.act(async () => {
      await hookRef.runPicker('file');
    });
    expect(onError).toHaveBeenCalledTimes(1);

    // AbortError is ignored silently
    (uploadAttachmentChunked as jest.Mock).mockRejectedValueOnce(new UploadAbortedError());
    await ReactTestRenderer.act(async () => {
      await hookRef.runPicker('media');
    });
    expect(onError).toHaveBeenCalledTimes(1);

    // Progress bar renders count & cancel button
    const onCancel = jest.fn();
    await ReactTestRenderer.act(async () => {
      tree.update(
        <SafeAreaProvider
          initialMetrics={{
            frame: { x: 0, y: 0, width: 390, height: 844 },
            insets: { top: 44, left: 0, right: 0, bottom: 34 },
          }}
        >
          <UploadProgressBar
            progress={{ name: 'doc.pdf', committed: 1, total: 3 }}
            onCancel={onCancel}
          />
        </SafeAreaProvider>,
      );
    });
    expect(allText(tree)).toContain('doc.pdf');
    expect(allText(tree)).toContain('(1/3)');
    await ReactTestRenderer.act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Cancel upload' }).props.onPress();
    });
    expect(onCancel).toHaveBeenCalled();

    alertSpy.mockRestore();
  });

  it('refuses to open picker when locked', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    let hookRef!: ReturnType<typeof useAttachmentUpload>;
    function LockedHarness() {
      hookRef = useAttachmentUpload({
        api: {} as ConcordApi,
        scope: { kind: 'channel', id: CID },
        locked: true,
        onUploaded: async () => {},
        onError: () => {},
      });
      return null;
    }
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(<LockedHarness />);
    });
    mounted = tree;
    await ReactTestRenderer.act(async () => {
      hookRef.openPicker();
      await hookRef.runPicker('file');
    });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(nativeMock.pickAttachment).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });
});

describe('isWebmMime (iOS WebM fallback)', () => {
  it('detects video/webm and audio/webm MIME types with or without codecs', () => {
    expect(isWebmMime('video/webm')).toBe(true);
    expect(isWebmMime('VIDEO/WEBM; codecs="vp9,opus"')).toBe(true);
    expect(isWebmMime('audio/webm')).toBe(true);
    expect(isWebmMime('video/mp4')).toBe(false);
    expect(isWebmMime('image/webp')).toBe(false);
    expect(Platform.OS).toBeDefined();
  });
});
