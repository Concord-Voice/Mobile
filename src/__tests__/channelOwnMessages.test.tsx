/**
 * The server leaves the sender out of a channel `message` broadcast, so the app itself must
 * show what the user just sent. Also covers attachments on received and loaded messages.
 */
import { AccessibilityInfo, Alert, FlatList, NativeModules } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ReactTestRenderer from 'react-test-renderer';
import {
  attachmentImageSize,
  decryptAttachment,
  downloadAttachment,
} from '../ConcordCrypto';
import type { ConcordApi } from '../core/ConcordApi';
import type { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import { uploadAttachmentChunked } from '../e2ee/attachmentUploadSession';
import { e2eeService } from '../e2ee/e2eeService';
import { classifyAttachmentFileType } from '../services/attachmentUploadService';
import { hydrateChannelMessages } from '../services/channelService';
import { attachRealtimeBridge } from '../services/realtimeBridge';
import { describeError, useSession } from '../state/session';
import { useChatStore } from '../stores/chatStore';
import { useMemberStore } from '../stores/memberStore';
import { usePermissionStore } from '../stores/permissionStore';
import { useProfileStore } from '../stores/profileStore';
import { useSecurityStore } from '../stores/securityStore';
import type { Channel } from '../types/chat';
import type { ServerWithRole } from '../types/server';
import { GifView } from '../ui/Chat';
import { ChannelChatScreen } from '../ui/ChannelChatScreen';
import { GifPickerSheet } from '../ui/components/GifPickerSheet';
import { LinkPreviewCard } from '../ui/components/LinkPreviewCard';
import {
  READ_MESSAGE_HISTORY,
  SEND_MESSAGES,
  VIEW_TEXT_CHANNELS,
} from '../utils/permissions';

jest.mock('../e2ee/attachmentUploadSession', () => ({
  ...jest.requireActual('../e2ee/attachmentUploadSession'),
  uploadAttachmentChunked: jest.fn(),
}));
jest.mock('../ConcordCrypto', () => ({
  ...jest.requireActual('../ConcordCrypto'),
  downloadAttachment: jest.fn(),
  decryptAttachment: jest.fn(),
  attachmentImageSize: jest.fn(),
}));

if (!NativeModules.ConcordCryptoModule) {
  NativeModules.ConcordCryptoModule = {};
}
const nativeMock = NativeModules.ConcordCryptoModule as {
  pickAttachment: jest.Mock;
};

const SRV = '11111111-1111-4111-8111-111111111111';
const CH = '22222222-2222-4222-8222-222222222222';
const ME = '33333333-3333-4333-8333-333333333333';
const PEER = '44444444-4444-4444-8444-444444444444';
const MSG = '55555555-5555-4555-8555-555555555555';
const FILE = '66666666-6666-4666-8666-666666666666';
const OLD = '77777777-7777-4777-8777-777777777777';
const NOW = '2026-01-01T00:00:00Z';

const SERVER: ServerWithRole = {
  id: SRV,
  name: 'HQ',
  owner_id: ME,
  role: 'member',
  member_count: 2,
  online_count: 1,
  allow_embedded_content: true,
  created_at: NOW,
  updated_at: NOW,
};
const CHANNEL: Channel = {
  id: CH,
  server_id: SRV,
  name: 'general',
  type: 'text',
  position: 0,
  created_at: NOW,
  updated_at: NOW,
};

const PDF = {
  id: FILE,
  fileType: 'file',
  mimeType: 'application/pdf',
  fileSize: 2048,
};
const loadedRow = (attachments: unknown[] = []) => ({
  id: OLD,
  userId: PEER,
  sender: 'Bob',
  content: 'cipher',
  keyVersion: 1,
  createdAt: NOW,
  attachments,
});

function fakeApi(rows: unknown[] = []): ConcordApi {
  return {
    listChannelMessagesPage: jest.fn(async () => ({
      messages: rows,
      rawCount: rows.length,
      oldestRawId: OLD,
    })),
    loadGifsAutomatically: jest.fn(async () => true),
    attachmentRequest: jest.fn(async () => ({
      url: 'https://concord.example/file',
      headers: {},
    })),
    trendingGifs: jest.fn(async () => []),
  } as unknown as ConcordApi;
}

type Handler = (event: unknown) => void;
function fakeWs() {
  const handlers = new Map<string, Handler>();
  const ws = {
    on: jest.fn((name: string, cb: Handler) => {
      handlers.set(name, cb);
      return () => handlers.delete(name);
    }),
    onConnectionState: jest.fn(() => () => {}),
    subscribeChannel: jest.fn(),
    unsubscribeChannel: jest.fn(),
    // Like the server: an ack for the sender and no `message` broadcast back.
    sendMessage: jest.fn(async () => MSG),
  };
  return {
    ws: ws as unknown as MobileWebSocketClient,
    sendMessage: ws.sendMessage,
    emit: (name: string, event: unknown) => handlers.get(name)?.(event),
  };
}

const initialSession = useSession.getState();
let tree: ReactTestRenderer.ReactTestRenderer | null = null;

async function act(run: () => void = () => {}): Promise<void> {
  await ReactTestRenderer.act(async () => {
    run();
    await new Promise<void>(resolve => setImmediate(resolve));
  });
}

async function openChannel(
  api: ConcordApi,
  ws: MobileWebSocketClient,
  server = SERVER,
) {
  await act(() => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <ChannelChatScreen
          server={server}
          channel={CHANNEL}
          api={api}
          ws={ws}
          onBack={() => {}}
        />
      </SafeAreaProvider>,
    );
  });
  await act();
  return tree!;
}

function textOf(node: ReactTestRenderer.ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('');
}
const count = (t: ReactTestRenderer.ReactTestRenderer, needle: string) =>
  textOf(t.root).split(needle).length - 1;
const pressable = (t: ReactTestRenderer.ReactTestRenderer, label: string) =>
  t.root.findAll(
    n => n.props.accessibilityLabel === label && n.props.onPress,
  )[0];

async function sendText(t: ReactTestRenderer.ReactTestRenderer, text: string) {
  const input = t.root.findByProps({ accessibilityLabel: 'Channel message' });
  await act(() => input.props.onChangeText(text));
  await act(() => pressable(t, 'Send message').props.onPress());
}

/** Picks a file through the composer's paperclip, as a user does. */
async function sendFile(
  t: ReactTestRenderer.ReactTestRenderer,
  picked: { name: string; mimeType: string },
  fileType: string,
) {
  nativeMock.pickAttachment = jest.fn(async () => ({
    uri: `file:///tmp/${picked.name}`,
    size: 2000,
    ...picked,
  }));
  jest.mocked(uploadAttachmentChunked).mockResolvedValue({
    file_id: FILE,
    storage_key: 'k',
    file_type: fileType,
    file_size: 2048,
  });
  jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    buttons?.find(b => b.text === 'File')?.onPress?.();
  });
  await act(() => pressable(t, 'Attach file').props.onPress());
  await act();
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  jest
    .spyOn(e2eeService, 'encryptForChannelWithVersion')
    .mockResolvedValue({ ciphertext: 'cipher', keyVersion: 1 });
  jest
    .spyOn(e2eeService, 'decryptForChannelWithVersion')
    .mockResolvedValue('Older hello');
  jest
    .spyOn(e2eeService, 'createChannelOperationGuard')
    .mockReturnValue({ assertCurrent: jest.fn() } as never);
  jest
    .spyOn(e2eeService, 'getChannelKeyMaterial')
    .mockResolvedValue({ channelKey: 'key', keyVersion: 1 } as never);
  useSession.setState({
    ...initialSession,
    stage: { kind: 'signed_in', userId: ME },
  });
  useChatStore.getState().reset();
  useMemberStore.getState().reset();
  useMemberStore.getState().setMembers(SRV, [
    {
      userId: ME,
      username: 'alice',
      displayName: 'Alice',
      status: 'online',
      roles: [],
    },
  ]);
  usePermissionStore.getState().reset();
  usePermissionStore
    .getState()
    .setServerPermissions(
      SRV,
      VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY + SEND_MESSAGES,
    );
  useSecurityStore.getState().setLocked(false);
});

afterEach(async () => {
  await act(() => tree?.unmount());
  tree = null;
  jest.restoreAllMocks();
});

describe('messages the user sends in a server channel', () => {
  it('shows sent text once, under their name, with no reload', async () => {
    const api = fakeApi([loadedRow()]);
    const { ws } = fakeWs();
    const t = await openChannel(api, ws);
    await sendText(t, 'Sent from here');
    expect(count(t, 'Sent from here')).toBe(1);
    expect(count(t, 'Alice')).toBe(1);
    expect(count(t, 'Older hello')).toBe(1);
    expect(api.listChannelMessagesPage).toHaveBeenCalledTimes(1);
  });

  it('shows a sent GIF once with no reload', async () => {
    const api = fakeApi();
    const { ws } = fakeWs();
    const t = await openChannel(api, ws);
    await act(() => t.root.findByType(GifPickerSheet).props.onSelect('happy-cat'));
    expect(t.root.findAllByType(GifView).map(g => g.props.slug)).toEqual(['happy-cat']);
    expect(api.listChannelMessagesPage).toHaveBeenCalledTimes(1);
  });

  it('shows a sent attachment once with no reload', async () => {
    const api = fakeApi([loadedRow()]);
    const { ws, sendMessage } = fakeWs();
    const t = await openChannel(api, ws);
    await sendFile(t, { name: 'a.pdf', mimeType: 'application/pdf' }, 'file');
    expect(sendMessage).toHaveBeenCalledWith(
      CH,
      'cipher',
      1,
      expect.any(String),
      { attachment_ids: [FILE] },
    );
    expect(count(t, 'File, 2.0 KB')).toBe(1);
    expect(count(t, 'Older hello')).toBe(1);
    expect(api.listChannelMessagesPage).toHaveBeenCalledTimes(1);
  });

  it('keeps one copy when the server also sends the message', async () => {
    const { ws, emit } = fakeWs();
    const t = await openChannel(fakeApi(), ws);
    const detach = attachRealtimeBridge(ws, fakeApi());
    await sendText(t, 'Only once');
    jest
      .mocked(e2eeService.decryptForChannelWithVersion)
      .mockResolvedValue('Only once');
    await act(() =>
      emit('message', {
        type: 'message',
        data: {
          id: MSG,
          channel_id: CH,
          user_id: ME,
          username: 'alice',
          content: 'cipher',
          key_version: 1,
          created_at: NOW,
          updated_at: NOW,
        },
      }),
    );
    expect(count(t, 'Only once')).toBe(1);
    detach();
  });

  it('keeps a message sent while the channel is still loading', async () => {
    const api = fakeApi();
    let finishLoading!: () => void;
    jest.mocked(api.listChannelMessagesPage).mockImplementation(
      () =>
        new Promise(resolve => {
          finishLoading = () =>
            resolve({
              messages: [loadedRow()],
              rawCount: 1,
              oldestRawId: OLD,
            } as never);
        }),
    );
    // Left over from the last visit and since deleted: the load still removes it.
    useChatStore.getState().setMessages(CH, [
      {
        id: 'stale',
        channel_id: CH,
        user_id: PEER,
        username: 'Bob',
        content: 'Deleted',
        created_at: NOW,
        updated_at: NOW,
      },
    ]);
    const t = await openChannel(api, fakeWs().ws);
    await sendText(t, 'Early');
    await act(() => finishLoading());
    expect(
      useChatStore.getState().messagesByScope.get(CH)?.map(m => m.content),
    ).toEqual(['Older hello', 'Early']);
  });

  it('keeps a message received during the load, but not an older page that arrives then', async () => {
    const row = (id: string) => ({
      id,
      channel_id: CH,
      user_id: PEER,
      username: 'Bob',
      content: id,
      created_at: NOW,
      updated_at: NOW,
    });
    const api = fakeApi([loadedRow()]);
    const store = useChatStore.getState();
    store.setMessages(CH, [row('seen before')]);
    const older = hydrateChannelMessages(
      fakeApi([{ ...loadedRow(), id: 'much older' }]),
      CH,
      { before: 'seen before' },
    );
    const load = hydrateChannelMessages(api, CH);
    store.addMessage(CH, row('just in'));
    await Promise.all([older, load]);
    expect(
      useChatStore.getState().messagesByScope.get(CH)?.map(m => m.content),
    ).toEqual(['Older hello', 'just in']);
  });

  it('keeps the later of two overlapping loads', async () => {
    const page = (...ids: string[]) =>
      fakeApi(ids.map(id => ({ ...loadedRow(), id })));
    const first = hydrateChannelMessages(page('m1', 'm2'), CH);
    const second = hydrateChannelMessages(page('m2', 'm3'), CH);
    await Promise.all([first, second]);
    expect(
      useChatStore.getState().messagesByScope.get(CH)?.map(m => m.id),
    ).toEqual(['m2', 'm3']);
  });

  it.each(['fails', 'is stored'])(
    'tells the user what became of a send that %s across a lock',
    async outcome => {
      const { ws, sendMessage } = fakeWs();
      let settle!: () => void;
      sendMessage.mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            settle = () =>
              outcome === 'fails' ? reject(new Error('no ack')) : resolve(MSG);
          }),
      );
      const api = fakeApi();
      // Same text as the send's own error, which the reload must still leave alone.
      jest
        .mocked(api.listChannelMessagesPage)
        .mockRejectedValueOnce(new Error('no ack'));
      const t = await openChannel(api, ws);
      await sendText(t, 'Hold on');
      await act(() => {
        e2eeService.clearKeys();
        useSecurityStore.getState().setLocked(true);
      });
      if (outcome === 'fails') await act(() => settle());
      await act(() => useSecurityStore.getState().setLocked(false));
      if (outcome !== 'fails') await act(() => settle());
      const input = t.root.findByProps({ accessibilityLabel: 'Channel message' });
      expect(input.props.value).toBe(outcome === 'fails' ? 'Hold on' : '');
      expect(count(t, describeError(new Error('no ack')))).toBe(outcome === 'fails' ? 1 : 0);
      expect(count(t, 'Hold on')).toBe(outcome === 'fails' ? 0 : 1);
    },
  );

  it('drops an older-messages error once a reload succeeds', async () => {
    const rows = Array.from({ length: 50 }, (_, n) => ({
      ...loadedRow(),
      id: `row ${n}`,
    }));
    const api = fakeApi(rows);
    const t = await openChannel(api, fakeWs().ws);
    const failure = new Error('offline');
    jest.mocked(api.listChannelMessagesPage).mockRejectedValueOnce(failure);
    await act(() =>
      t.root
        .findByProps({ accessibilityLabel: 'Load older channel messages' })
        .props.onPress(),
    );
    expect(count(t, describeError(failure))).toBe(1);
    await act(() => useSecurityStore.getState().setLocked(true));
    await act(() => useSecurityStore.getState().setLocked(false));
    expect(count(t, describeError(failure))).toBe(0);
  });

  it('loads the channel again after an unlock, and not while locked', async () => {
    const api = fakeApi([loadedRow()]);
    const { ws } = fakeWs();
    const t = await openChannel(api, ws);
    await act(() => useSecurityStore.getState().setLocked(true));
    expect(api.listChannelMessagesPage).toHaveBeenCalledTimes(1);
    await act(() => useSecurityStore.getState().setLocked(false));
    expect(api.listChannelMessagesPage).toHaveBeenCalledTimes(2);
    expect(ws.subscribeChannel).toHaveBeenCalledTimes(1);
    expect(count(t, 'Older hello')).toBe(1);
  });

  it('names the sender once the member list arrives', async () => {
    const members = useMemberStore.getState().membersByServer.get(SRV)!;
    useMemberStore.getState().reset();
    const t = await openChannel(fakeApi(), fakeWs().ws);
    await sendText(t, 'Hi');
    expect(count(t, 'You')).toBe(1);
    await act(() => useMemberStore.getState().setMembers(SRV, members));
    expect(count(t, 'You')).toBe(0);
    expect(count(t, 'Alice')).toBe(1);
  });

  it('uses the profile name when the member list never arrives', async () => {
    useMemberStore.getState().reset();
    useProfileStore.setState({ profile: { username: 'alice99' } as never });
    const t = await openChannel(fakeApi(), fakeWs().ws);
    await sendText(t, 'Hi');
    expect(count(t, 'alice99')).toBe(1);
    useProfileStore.setState({ profile: null });
  });

  it.each([true, false])(
    'offers a preview of a sent link only if the server allows it (%s)',
    async allowed => {
      const t = await openChannel(fakeApi(), fakeWs().ws, {
        ...SERVER,
        allow_embedded_content: allowed,
      });
      await sendText(t, 'See https://example.com/page');
      expect(t.root.findAllByType(LinkPreviewCard)).toHaveLength(allowed ? 1 : 0);
    },
  );

  it('adds nothing when the send fails', async () => {
    const { ws, sendMessage } = fakeWs();
    sendMessage.mockRejectedValue(new Error('no ack'));
    const t = await openChannel(fakeApi(), ws);
    await sendText(t, 'Lost');
    expect(useChatStore.getState().messagesByScope.get(CH)).toEqual([]);
  });

  it('adds nothing when the user signs out before the ack', async () => {
    const { ws } = fakeWs();
    const t = await openChannel(fakeApi(), ws);
    jest.mocked(ws.sendMessage).mockImplementation(async () => {
      useSession.setState({ api: fakeApi() });
      return MSG;
    });
    await sendText(t, 'Secret');
    expect(useChatStore.getState().messagesByScope.get(CH)).toEqual([]);
  });
});

describe('attachments in a server channel', () => {
  it('keeps attachments on loaded messages, and opens one with its own key version', async () => {
    const byVersion = jest
      .spyOn(e2eeService, 'getChannelKeyByVersion')
      .mockResolvedValue('key-3' as never);
    jest.mocked(downloadAttachment).mockResolvedValue({
      id: 'dl',
      keyVersion: '3',
      mimeType: 'application/pdf',
    } as never);
    jest
      .mocked(decryptAttachment)
      .mockResolvedValue({ uri: 'file:///x.pdf', size: 2048 } as never);
    const t = await openChannel(fakeApi([loadedRow([PDF])]), fakeWs().ws);
    expect(count(t, 'File, 2.0 KB')).toBe(1);

    const card = t.root
      .findAll(n => n.props.onPress && textOf(n).includes('File, 2.0 KB'))
      .pop()!;
    await act(() => card.props.onPress());
    await act();
    expect(byVersion).toHaveBeenCalledWith(CH, 3);
    expect(decryptAttachment).toHaveBeenCalledWith('dl', 'key-3', 'pdf');
  });

  it('opens a file with no key version under the current key', async () => {
    const current = jest
      .spyOn(e2eeService, 'getChannelKey')
      .mockResolvedValue('key-now' as never);
    jest
      .mocked(downloadAttachment)
      .mockResolvedValue({ id: 'dl', keyVersion: null, mimeType: null } as never);
    jest
      .mocked(decryptAttachment)
      .mockResolvedValue({ uri: 'file:///x.png', size: 9 } as never);
    const photo = { ...PDF, fileType: 'photo', mimeType: 'image/png' };
    const t = await openChannel(fakeApi([loadedRow([photo])]), fakeWs().ws);
    expect(downloadAttachment).not.toHaveBeenCalled();
    // A photo loads by itself once its message is on screen.
    await act(() =>
      t.root
        .findByType(FlatList)
        .props.onViewableItemsChanged({ viewableItems: [{ key: OLD }] }),
    );
    await act();
    expect(current).toHaveBeenCalledWith(CH);
    expect(decryptAttachment).toHaveBeenCalledWith('dl', 'key-now', 'png');
  });

  it('keeps a photo on screen when another message arrives, and opens none while locked', async () => {
    jest.spyOn(e2eeService, 'getChannelKey').mockResolvedValue('key' as never);
    jest
      .mocked(downloadAttachment)
      .mockResolvedValue({ id: 'dl', keyVersion: null, mimeType: null } as never);
    jest
      .mocked(decryptAttachment)
      .mockResolvedValue({ uri: 'file:///y.png', size: 9 } as never);
    jest.mocked(attachmentImageSize).mockResolvedValue({ width: 4, height: 3 });
    const photo = { ...PDF, fileType: 'photo', mimeType: 'image/png' };
    const t = await openChannel(fakeApi([loadedRow([photo])]), fakeWs().ws);
    await act(() =>
      t.root
        .findByType(FlatList)
        .props.onViewableItemsChanged({ viewableItems: [{ key: OLD }] }),
    );
    await act();
    const shown = () =>
      t.root.findAll(n => n.props.source?.uri === 'file:///y.png').length > 0;
    expect(shown()).toBe(true);
    // Synchronous on purpose: a reload drops the photo until the file opens again.
    ReactTestRenderer.act(() => {
      useChatStore.getState().addMessage(CH, {
        id: MSG,
        channel_id: CH,
        user_id: PEER,
        username: 'Bob',
        content: 'Next',
        created_at: NOW,
        updated_at: NOW,
      });
    });
    expect(count(t, 'Next')).toBe(1);
    expect(shown()).toBe(true);

    await act(() => useSecurityStore.getState().setLocked(true));
    await act();
    expect(downloadAttachment).toHaveBeenCalledTimes(1);
    await act(() => useSecurityStore.getState().setLocked(false));
    await act();
    expect(downloadAttachment).toHaveBeenCalledTimes(2);
    expect(shown()).toBe(true);
  });

  it.each(['queued', 'requested', 'downloading'])(
    'opens no file that was still %s when the app locked',
    async stage => {
      jest.spyOn(e2eeService, 'getChannelKey').mockResolvedValue('key' as never);
      let finish!: () => void;
      jest.mocked(downloadAttachment).mockImplementation(
        () =>
          new Promise(resolve => {
            finish = () =>
              resolve({ id: 'dl', keyVersion: null, mimeType: null } as never);
          }),
      );
      const photo = { ...PDF, fileType: 'photo', mimeType: 'image/png' };
      const files = [photo, { ...photo, id: MSG }];
      const api = fakeApi([loadedRow(stage === 'queued' ? files : [photo])]);
      const request = await api.attachmentRequest(photo.id);
      let grant!: () => void;
      if (stage === 'requested')
        jest.mocked(api.attachmentRequest).mockImplementation(
          () =>
            new Promise(resolve => {
              grant = () => resolve(request);
            }),
        );
      const t = await openChannel(api, fakeWs().ws);
      await act(() =>
        t.root
          .findByType(FlatList)
          .props.onViewableItemsChanged({ viewableItems: [{ key: OLD }] }),
      );
      const started = stage === 'requested' ? 0 : 1;
      expect(downloadAttachment).toHaveBeenCalledTimes(started);
      await act(() => {
        e2eeService.clearKeys();
        useSecurityStore.getState().setLocked(true);
      });
      await act(() => (stage === 'requested' ? grant() : finish()));
      await act();
      expect(downloadAttachment).toHaveBeenCalledTimes(started);
      expect(decryptAttachment).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['the user turned GIF loading off', async () => false],
    ['the setting cannot be read', () => Promise.reject(new Error('offline'))],
  ])('waits for a tap on an animated image when %s', async (_why, setting) => {
    const gif = { ...PDF, fileType: 'animated', mimeType: 'image/gif' };
    const api = fakeApi([loadedRow([gif])]);
    jest.mocked(api.loadGifsAutomatically).mockImplementation(setting);
    const t = await openChannel(api, fakeWs().ws);
    await act(() =>
      t.root
        .findByType(FlatList)
        .props.onViewableItemsChanged({ viewableItems: [{ key: OLD }] }),
    );
    expect(count(t, 'Tap to load GIF')).toBe(1);
    expect(downloadAttachment).not.toHaveBeenCalled();
  });

  it('shows an attachment kind it does not know as a file', async () => {
    await hydrateChannelMessages(
      fakeApi([loadedRow([{ ...PDF, fileType: 'hologram' }])]),
      CH,
    );
    expect(
      useChatStore.getState().messagesByScope.get(CH)?.[0].attachments,
    ).toEqual([
      { id: FILE, file_type: 'file', mime_type: 'application/pdf', file_size: 2048 },
    ]);
  });

  it('keeps attachments on live messages, without the blank body sent beside them', async () => {
    const { ws, emit } = fakeWs();
    const t = await openChannel(fakeApi(), ws);
    const detach = attachRealtimeBridge(ws, fakeApi());
    jest.mocked(e2eeService.decryptForChannelWithVersion).mockResolvedValue(' ');
    await act(() =>
      emit('message', {
        type: 'message',
        data: {
          id: MSG,
          channel_id: CH,
          user_id: PEER,
          username: 'bob',
          content: 'cipher',
          key_version: 1,
          created_at: NOW,
          updated_at: NOW,
          attachments: [
            { id: FILE, file_type: 'file', mime_type: 'application/pdf', file_size: 2048 },
          ],
        },
      }),
    );
    expect(count(t, 'File, 2.0 KB')).toBe(1);
    expect(useChatStore.getState().messagesByScope.get(CH)?.[0].content).toBe('');
    detach();
  });

  it('labels uploads with the kinds the server stores, so photos are not plain files', () => {
    expect(classifyAttachmentFileType('image/jpeg')).toBe('photo');
    expect(classifyAttachmentFileType('IMAGE/GIF; q=1')).toBe('animated');
    expect(classifyAttachmentFileType('image/svg+xml')).toBe('file');
  });
});
