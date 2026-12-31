import type { ReactElement } from 'react';
import { AccessibilityInfo, Alert } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ReactTestRenderer from 'react-test-renderer';
import { ApiError, ConcordApi } from '../core/ConcordApi';
import { DmSocket, type SocketLike } from '../core/DmSocket';
import { type ChatLine, Conversation } from '../state/conversation';
import { useSession } from '../state/session';
import { useDMStore } from '../stores/dmStore';
import { useDraftMessageStore } from '../stores/draftMessageStore';
import { useSecurityStore } from '../stores/securityStore';
import { Chat } from '../ui/Chat';
import { EmojiPickerSheet } from '../ui/components/EmojiPickerSheet';
import { GifPickerSheet } from '../ui/components/GifPickerSheet';
import { MessageActionSheet } from '../ui/components/MessageActionSheet';
import { PinnedMessagesModal } from '../ui/components/PinnedMessagesModal';
import {
  describeDeleteRefusal,
  toDeleteRefusalView,
} from '../utils/deleteRefusal';

jest.mock('../ConcordCrypto', () => ({
  ...jest.requireActual('../ConcordCrypto'),
  encryptMessage: jest.fn(async (plaintext: string) => `enc:${plaintext}`),
  decryptMessage: jest.fn(async (ciphertext: string) =>
    ciphertext.replace(/^enc:/, ''),
  ),
  releaseKey: jest.fn(),
  unwrapChannelKey: jest.fn(),
  downloadAttachment: jest.fn(),
  decryptAttachment: jest.fn(),
  attachmentImageSize: jest.fn(),
  deleteAttachment: jest.fn(),
  previewAttachment: jest.fn(),
  readAttachmentText: jest.fn(),
  saveAttachment: jest.fn(),
  shareAttachment: jest.fn(),
}));

const CID = '11111111-1111-4111-8111-111111111111';
const MID = '22222222-2222-4222-8222-222222222222';
const MID2 = '33333333-3333-4333-8333-333333333333';

let mounted: ReactTestRenderer.ReactTestRenderer | null = null;
const initialSession = useSession.getState();

function collectText(node: ReactTestRenderer.ReactTestInstance | string): string {
  if (typeof node === 'string') return node;
  return node.children.map(collectText).join(' ');
}

function allText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root.children.map(collectText).join(' ');
}

jest.setTimeout(15_000);

async function flushAsync(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
  });
}

async function renderNode(el: ReactElement): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(el);
  });
  mounted = tree;
  await flushAsync();
  return tree;
}

async function pressByLabel(
  tree: ReactTestRenderer.ReactTestRenderer,
  label: string,
): Promise<void> {
  const node = tree.root.findAll(
    n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];
  if (!node) throw new Error(`No pressable with label "${label}"`);
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
  });
  await flushAsync();
}

beforeEach(() => {
  jest.clearAllMocks();
  jest
    .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
    .mockResolvedValue(true);
  useSecurityStore.setState({ locked: false });
  useDMStore.getState().reset();
  useDraftMessageStore.getState().reset();
  useSession.setState({ ...initialSession, stage: { kind: 'signed_in', userId: 'me' } });
});

afterEach(async () => {
  const current = mounted;
  mounted = null;
  if (current) {
    await ReactTestRenderer.act(async () => {
      current.unmount();
    });
  }
  jest.restoreAllMocks();
});

describe('#199 PR 2 — deleteRefusal', () => {
  it('classifies 429 verification vs request rate limits and Retry-After', () => {
    const reqLimit = toDeleteRefusalView(429, {}, '12');
    expect(reqLimit).toEqual({
      view: 'wait',
      reason: 'requests',
      retryAfterSeconds: 12,
    });
    expect(describeDeleteRefusal(reqLimit)).toContain('12s');

    const verifyLimit = toDeleteRefusalView(
      429,
      { error: 'Too many verification attempts' },
      '30',
    );
    expect(verifyLimit).toEqual({
      view: 'wait',
      reason: 'verification',
      retryAfterSeconds: 30,
    });
    expect(describeDeleteRefusal(verifyLimit)).toContain(
      'Too many verification attempts',
    );
  });

  it('classifies 503 unavailable, 403 step-up states, and generic failures', () => {
    expect(toDeleteRefusalView(503, {}, null)).toEqual({ view: 'unavailable' });
    expect(describeDeleteRefusal({ view: 'unavailable' })).toContain(
      'Nothing was deleted',
    );

    expect(
      toDeleteRefusalView(403, { mfa_required: true, methods: ['totp'] }, null),
    ).toEqual({ view: 'confirm', methods: ['totp'] });
    expect(
      toDeleteRefusalView(403, { mfa_enrollment_required: true }, null),
    ).toEqual({ view: 'enroll' });
    expect(
      toDeleteRefusalView(403, { password_required: true }, null),
    ).toEqual({ view: 'password' });
    expect(
      toDeleteRefusalView(500, { error: 'boom' }, null),
    ).toEqual({ view: 'failed', message: 'boom', retryAfterSeconds: undefined });
    expect(describeDeleteRefusal({ view: 'confirm', methods: ['totp'] })).toContain('verification');
    expect(describeDeleteRefusal({ view: 'password' })).toContain('password');
    expect(describeDeleteRefusal({ view: 'enroll' })).toContain('authenticator');
    expect(describeDeleteRefusal({ view: 'wait', reason: 'requests' })).toContain('moment');
    expect(describeDeleteRefusal({ view: 'failed' })).toContain("Couldn't delete");
  });

  it.each([
    [{ mfa_enrollment_required: true }, { view: 'enroll' }],
    [
      { password_required: true, delete_rate_limited: true },
      { view: 'password' },
    ],
    [
      { mfa_enrollment_required: true, delete_rate_limited: true },
      { view: 'enroll' },
    ],
    [
      { mfa_required: true, methods: ['totp'], delete_rate_limited: true },
      { view: 'confirm', methods: ['totp'] },
    ],
    // Body sent for an invalid MFA code.
    [{ delete_rate_limited: true }, { view: 'confirm', methods: [] }],
  ])('names the step the server asks for in a 403 body %j', (body, view) => {
    expect(toDeleteRefusalView(403, body, null)).toEqual(view);
  });
});

describe('#199 PR 2 — DmSocket reply_to_id and dm_typing', () => {
  it('sends reply_to_id and parses inbound/outbound dm_typing frames', async () => {
    let rawSocket!: SocketLike;
    const sent: string[] = [];
    const opened = DmSocket.open('wss://example.com/ws', () => {
      rawSocket = {
        send: data => {
          sent.push(data);
          const parsed = JSON.parse(data) as {
            type: string;
            data: { nonce?: string };
          };
          if (parsed.type === 'dm_message' && parsed.data.nonce) {
            const nonce = parsed.data.nonce;
            setImmediate(() => {
              rawSocket.onmessage?.({
                data: JSON.stringify({
                  type: 'dm_message_ack',
                  data: { id: MID, nonce },
                }),
              });
            });
          }
        },
        close: jest.fn(),
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
      };
      setImmediate(() => rawSocket.onopen?.());
      return rawSocket;
    });

    const socket = await opened;
    const typingEvents: unknown[] = [];
    socket.onTyping = e => typingEvents.push(e);

    socket.sendTyping(CID, true);
    rawSocket.onmessage?.({
      data: JSON.stringify({
        type: 'dm_typing',
        data: {
          conversation_id: CID,
          user_id: 'peer-1',
          display_name: 'Alice',
          is_typing: true,
        },
      }),
    });
    expect(typingEvents).toEqual([
      { conversationId: CID, userId: 'peer-1', username: 'Alice', isTyping: true },
    ]);

    const ack = await socket.send(CID, 'cipher', 1, 'nonce-1', {
      replyToId: MID2,
    });
    expect(ack).toEqual({ id: MID, attachments: [] });
    const frames = sent.map(s => JSON.parse(s) as { type: string; data: Record<string, unknown> });
    expect(frames[0]).toEqual({
      type: 'dm_typing',
      data: { conversation_id: CID, is_typing: true },
    });
    expect(frames[1].data.reply_to_id).toBe(MID2);

    socket.close();
  });
});

describe('#199 PR 2 — Conversation edit, delete, pin, and typing', () => {
  it('edits preserving gifSlug and retries once on 409 epoch_revoked', async () => {
    const editDmMessage = jest
      .fn()
      .mockRejectedValueOnce(new ApiError(409, 'epoch_revoked'))
      .mockResolvedValueOnce({ editedAt: '2026-12-28T12:00:00.000Z' });
    const api = {
      wsReconnect: { active: true },
      editDmMessage,
      dmKey: jest.fn().mockResolvedValue({ wrappedKey: 'w', keyVersion: 2 }),
    } as unknown as ConcordApi;

    const conv = new Conversation(api, 'id' as never, CID, 'me');
    (conv as unknown as { current: number; keyFor: () => Promise<string> }).current = 1;
    (conv as unknown as { keyFor: () => Promise<string> }).keyFor = async () => 'k';
    conv.lines = [
      { id: MID, userId: 'me', sender: 'You', text: 'old', gifSlug: 'funny-cat' },
    ];

    await conv.editMessage(MID, 'new caption');
    expect(editDmMessage).toHaveBeenCalledTimes(2);
    expect(editDmMessage.mock.calls[0][2]).toContain('funny-cat');
    expect(conv.lines[0].text).toBe('new caption');
    expect(conv.lines[0].editedAt).toBe('2026-12-28T12:00:00.000Z');
  });

  it('maps delete refusal without removing the line, and removes on 2xx', async () => {
    const deleteDmMessage = jest
      .fn()
      .mockRejectedValueOnce(new ApiError(429, 'step_up_budget_exhausted', undefined, '45'))
      .mockResolvedValueOnce(undefined);
    const api = {
      wsReconnect: { active: true },
      deleteDmMessage,
    } as unknown as ConcordApi;
    const conv = new Conversation(api, 'id' as never, CID, 'me');
    conv.lines = [{ id: MID, userId: 'me', sender: 'You', text: 'hello' }];

    const refused = await conv.deleteMessage(MID);
    expect(refused).toEqual({
      ok: false,
      refusal: { view: 'wait', reason: 'verification', retryAfterSeconds: 45 },
    });
    expect(conv.lines).toHaveLength(1);

    const deleted = await conv.deleteMessage(MID);
    expect(deleted).toEqual({ ok: true });
    expect(conv.lines).toHaveLength(0);
  });

  it('pins, unpins, and loads decrypted pinned messages', async () => {
    const pinMessage = jest
      .fn()
      .mockResolvedValue({ messageId: MID, pinnedAt: '2026-12-28T12:00:00.000Z' });
    const unpinMessage = jest.fn().mockResolvedValue(undefined);
    const listPins = jest.fn().mockResolvedValue([
      {
        id: MID,
        userId: 'peer',
        sender: 'Alice',
        content: 'enc:pinned text',
        keyVersion: 1,
        createdAt: '2026-12-28T11:00:00.000Z',
        pinnedAt: '2026-12-28T12:00:00.000Z',
        attachments: [],
      },
    ]);
    const api = {
      wsReconnect: { active: true },
      pinMessage,
      unpinMessage,
      listPins,
    } as unknown as ConcordApi;
    const conv = new Conversation(api, 'id' as never, CID, 'me');
    (conv as unknown as { decrypt: (m: { id: string; userId: string; sender?: string }) => Promise<ChatLine> }).decrypt =
      async m => ({
        id: m.id,
        userId: m.userId,
        sender: m.sender ?? '',
        text: 'pinned text',
      });
    conv.lines = [{ id: MID, userId: 'peer', sender: 'Alice', text: 'pinned text' }];

    expect(await conv.togglePin(MID)).toBe(true);
    expect(conv.lines[0].pinnedAt).toBe('2026-12-28T12:00:00.000Z');

    const pins = await conv.loadPins();
    expect(pins).toHaveLength(1);
    expect(pins[0].text).toBe('pinned text');

    expect(await conv.togglePin(MID)).toBe(false);
    expect(conv.lines[0].pinnedAt).toBeUndefined();

    // Unpinning a message outside loaded `lines` must call unpinMessage, never pinMessage.
    unpinMessage.mockClear();
    pinMessage.mockClear();
    await conv.unpinMessage(MID2);
    expect(unpinMessage).toHaveBeenCalledWith(MID2);
    expect(pinMessage).not.toHaveBeenCalled();
  });
});

describe('#199 PR 2 — Action, Pins, Emoji, and GIF UI sheets', () => {
  it('triggers Reply, Pin, Edit, and Delete from MessageActionSheet', async () => {
    const msg: ChatLine = { id: MID, userId: 'me', sender: 'You', text: 'hello' };
    const onReply = jest.fn();
    const onTogglePin = jest.fn();
    const onEdit = jest.fn();
    const onDelete = jest.fn();
    const onClose = jest.fn();

    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { gif: jest.fn().mockResolvedValue(null) } as unknown as ConcordApi,
      identity: 'id' as never,
    });
    const tree = await renderNode(
      <MessageActionSheet
        visible
        message={msg}
        isMine
        onClose={onClose}
        onReply={onReply}
        onReact={jest.fn()}
        onOpenEmojiPicker={jest.fn()}
        onTogglePin={onTogglePin}
        onEdit={onEdit}
        onDelete={onDelete}
        onBlockUser={jest.fn()}
      />,
    );

    await pressByLabel(tree, 'Reply');
    expect(onReply).toHaveBeenCalledWith(msg);
    await pressByLabel(tree, 'Pin message');
    expect(onTogglePin).toHaveBeenCalledWith(msg);
    await pressByLabel(tree, 'Edit message');
    expect(onEdit).toHaveBeenCalledWith(msg);
    await pressByLabel(tree, 'Delete message');
    expect(onDelete).toHaveBeenCalledWith(msg);

    const onReact = jest.fn();
    const onOpenEmojiPicker = jest.fn();
    const onBlockUser = jest.fn();
    await ReactTestRenderer.act(async () => {
      tree.update(
        <MessageActionSheet
          visible
          message={{ ...msg, userId: 'peer', pinnedAt: '2026-12-28T00:00:00.000Z' }}
          isMine={false}
          onClose={onClose}
          onReply={onReply}
          onReact={onReact}
          onOpenEmojiPicker={onOpenEmojiPicker}
          onTogglePin={onTogglePin}
          onEdit={onEdit}
          onDelete={onDelete}
          onBlockUser={onBlockUser}
        />,
      );
    });
    await pressByLabel(tree, 'React with 👍');
    expect(onReact).toHaveBeenCalled();
    await pressByLabel(tree, 'More reactions');
    expect(onOpenEmojiPicker).toHaveBeenCalled();
    await pressByLabel(tree, 'Block user');
    expect(onBlockUser).toHaveBeenCalled();
  });

  it('shows error + Retry in PinnedMessagesModal and GifPickerSheet', async () => {
    const loadPins = jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([]);
    const pinsTree = await renderNode(
      <PinnedMessagesModal
        visible
        loadPins={loadPins}
        onUnpin={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    expect(allText(pinsTree)).toContain("Couldn't load pins");
    await pressByLabel(pinsTree, 'Retry loading pins');
    expect(allText(pinsTree)).toContain('No pinned messages');

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const trendingGifs = jest
      .fn()
      .mockRejectedValueOnce(new Error('gif down'))
      .mockResolvedValueOnce([]);
    const mediaSource = jest.fn(uri => ({ uri, headers: { Authorization: 'Bearer tok' } }));
    const gifTree = await renderNode(
      <GifPickerSheet
        visible
        api={{ klipyCustomerId: jest.fn().mockResolvedValue(null), notifyGifShared: jest.fn().mockResolvedValue(undefined), trendingGifs, searchGifs: jest.fn().mockResolvedValue([]), mediaSource } as unknown as ConcordApi}
        onSelect={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    await ReactTestRenderer.act(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    expect(allText(gifTree)).toContain("Couldn't load GIFs");
    await pressByLabel(gifTree, 'Retry loading GIFs');
    expect(allText(gifTree)).toContain('No GIFs found');
  });

  it('loads and unpins messages in PinnedMessagesModal', async () => {
    const loadPins = jest
      .fn()
      .mockResolvedValue([{ id: MID, userId: 'peer', sender: 'Alice', text: 'Saved note' }]);
    const onUnpin = jest.fn().mockResolvedValue(undefined);
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { gif: jest.fn().mockResolvedValue(null) } as unknown as ConcordApi,
      identity: 'id' as never,
    });
    const tree = await renderNode(
      <PinnedMessagesModal
        visible
        loadPins={loadPins}
        onUnpin={onUnpin}
        onClose={jest.fn()}
      />,
    );
    expect(allText(tree)).toContain('Saved note');
    await pressByLabel(tree, 'Unpin message from Alice');
    expect(onUnpin).toHaveBeenCalledWith(MID);
    expect(allText(tree)).toContain('No pinned messages');
  });

  it('filters and selects an emoji in EmojiPickerSheet', async () => {
    const onSelect = jest.fn();
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { gif: jest.fn().mockResolvedValue(null) } as unknown as ConcordApi,
      identity: 'id' as never,
    });
    const tree = await renderNode(
      <EmojiPickerSheet visible onSelect={onSelect} onClose={jest.fn()} />,
    );
    const input = tree.root.findByProps({ accessibilityLabel: 'Search emoji' });
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('rocket');
    });
    await pressByLabel(tree, 'rocket launch ship');
    expect(onSelect).toHaveBeenCalledWith('🚀');
  });

  it('loads trending GIFs and selects one via GifPickerSheet', async () => {
    const trendingGifs = jest.fn().mockResolvedValue([
      {
        slug: 'happy-cat',
        title: 'Happy Cat',
        uri: 'https://api.example/klipy/media?url=https%3A%2F%2Fcdn.example%2Fcat.gif',
      },
    ]);
    const mediaSource = jest.fn(uri => ({
      uri,
      headers: { Authorization: 'Bearer tok' },
    }));
    const onSelect = jest.fn();
    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { gif: jest.fn().mockResolvedValue(null) } as unknown as ConcordApi,
      identity: 'id' as never,
    });
    const tree = await renderNode(
      <GifPickerSheet
        visible
        api={{ klipyCustomerId: jest.fn().mockResolvedValue(null), notifyGifShared: jest.fn().mockResolvedValue(undefined), trendingGifs, searchGifs: jest.fn(), mediaSource } as unknown as ConcordApi}
        onSelect={onSelect}
        onClose={jest.fn()}
      />,
    );
    await ReactTestRenderer.act(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    expect(trendingGifs).toHaveBeenCalled();
    expect(mediaSource).toHaveBeenCalled();
    await pressByLabel(tree, 'Happy Cat');
    expect(onSelect).toHaveBeenCalledWith('happy-cat');
  });

  it('wires pins button, emoji picker, reply quote, and app-lock modal clearing in Chat', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const fakeConv = {
      lines: [
        { id: MID, userId: 'peer', sender: 'Alice', text: 'Original' },
        {
          id: MID2,
          userId: 'me',
          sender: 'You',
          text: 'Reply text',
          replyToId: MID,
          pinnedAt: '2026-12-28T12:00:00.000Z',
        },
      ],
      dropped: false,
      hasOlder: false,
      loadingOlder: false,
      activeTypers: ['Alice'],
      onChange: null as (() => void) | null,
      start: jest.fn().mockResolvedValue(undefined),
      close: jest.fn(),
      send: jest.fn().mockResolvedValue(undefined),
      sendTyping: jest.fn(),
      loadPins: jest.fn().mockResolvedValue([]),
      togglePin: jest.fn().mockResolvedValue(true),
      toggleReaction: jest.fn().mockResolvedValue(undefined),
      editMessage: jest.fn().mockResolvedValue(undefined),
      deleteMessage: jest.fn().mockResolvedValue({ ok: true }),
    };

    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: { gif: jest.fn().mockResolvedValue(null) } as unknown as ConcordApi,
      identity: 'id' as never,
    });
    const tree = await renderNode(
      <SafeAreaProvider>
        <Chat
          dm={{ id: CID, title: 'Alice', unreadCount: 0, lastActivity: '' }}
          onBack={jest.fn()}
          open={() => fakeConv as unknown as Conversation}
        />
      </SafeAreaProvider>,
    );

    expect(allText(tree)).toContain('Alice is typing…');
    expect(allText(tree)).toContain('Alice: Original');
    expect(allText(tree)).toContain('Pinned');

    await pressByLabel(tree, 'Open emoji picker');
    expect(allText(tree)).toContain('Emoji');

    // Locking the app immediately closes open modals.
    await ReactTestRenderer.act(async () => {
      useSecurityStore.setState({ locked: true });
    });
    expect(tree.root.findAllByType(EmojiPickerSheet)[0].props.visible).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('exercises edit, reply, cancel, pin, delete, block, typing, and GIF send in Chat', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const blockUser = jest.fn().mockResolvedValue(undefined);
    const trendingGifs = jest.fn().mockResolvedValue([
      {
        slug: 'wave-gif',
        title: 'Wave GIF',
        uri: 'https://api.example/klipy/media?url=https%3A%2F%2Fcdn.example%2Fwave.gif',
      },
    ]);
    const mediaSource = jest.fn(uri => ({
      uri,
      headers: { Authorization: 'Bearer tok' },
    }));
    const fakeConv = {
      lines: [
        { id: MID, userId: 'peer', sender: 'Alice', text: 'Original' },
        { id: MID2, userId: 'me', sender: 'You', text: 'Mine' },
      ],
      dropped: false,
      hasOlder: false,
      loadingOlder: false,
      activeTypers: ['Alice', 'Bob'],
      onChange: null as (() => void) | null,
      start: jest.fn().mockResolvedValue(undefined),
      close: jest.fn(),
      send: jest.fn().mockResolvedValue(undefined),
      sendTyping: jest.fn(),
      loadPins: jest.fn().mockResolvedValue([]),
      togglePin: jest.fn().mockResolvedValue(true),
      unpinMessage: jest.fn().mockResolvedValue(undefined),
      toggleReaction: jest.fn().mockResolvedValue(undefined),
      editMessage: jest.fn().mockResolvedValue(undefined),
      deleteMessage: jest.fn().mockResolvedValue({
        ok: false,
        refusal: { view: 'unavailable' as const },
      }),
    };

    useSession.setState({
      stage: { kind: 'signed_in', userId: 'me' },
      api: {
        gif: jest.fn().mockResolvedValue(null),
        blockUser,
        klipyCustomerId: jest.fn().mockResolvedValue(null),
        notifyGifShared: jest.fn().mockResolvedValue(undefined),
        trendingGifs,
        searchGifs: jest.fn().mockResolvedValue([]),
        mediaSource,
      } as unknown as ConcordApi,
      identity: 'id' as never,
    });
    const tree = await renderNode(
      <SafeAreaProvider>
        <Chat
          dm={{ id: CID, title: 'Alice', unreadCount: 0, lastActivity: '' }}
          onBack={jest.fn()}
          open={() => fakeConv as unknown as Conversation}
        />
      </SafeAreaProvider>,
    );

    expect(allText(tree)).toContain('Alice and Bob are typing…');

    // Open action sheet via longPress on our own message, edit it, and save
    const sheet = tree.root.findByType(MessageActionSheet);
    await ReactTestRenderer.act(async () => {
      sheet.props.onEdit(fakeConv.lines[1]);
    });
    expect(allText(tree)).toContain('Editing message');
    await pressByLabel(tree, 'Save edit');
    expect(fakeConv.editMessage).toHaveBeenCalledWith(MID2, 'Mine');

    // Reply + Cancel
    await ReactTestRenderer.act(async () => {
      sheet.props.onReply(fakeConv.lines[0]);
    });
    expect(allText(tree)).toContain('Replying to Alice');
    await pressByLabel(tree, 'Cancel reply or edit');

    // Reply + Send
    await ReactTestRenderer.act(async () => {
      sheet.props.onReply(fakeConv.lines[0]);
    });
    const msgInput = tree.root.findByProps({ accessibilityLabel: 'Message' });
    await ReactTestRenderer.act(async () => {
      msgInput.props.onChangeText('hi back');
    });
    expect(fakeConv.sendTyping).toHaveBeenCalledWith(true);
    await pressByLabel(tree, 'Send');
    expect(fakeConv.send).toHaveBeenCalledWith('hi back', { replyToId: MID });

    // Pin, Delete (confirm alert), Block (confirm alert)
    await ReactTestRenderer.act(async () => {
      sheet.props.onTogglePin(fakeConv.lines[1]);
    });
    expect(fakeConv.togglePin).toHaveBeenCalledWith(MID2);

    await ReactTestRenderer.act(async () => {
      sheet.props.onDelete(fakeConv.lines[1]);
    });
    const deleteBtns = alertSpy.mock.calls[0]?.[2] ?? [];
    await ReactTestRenderer.act(async () => {
      deleteBtns[1]?.onPress?.();
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    expect(fakeConv.deleteMessage).toHaveBeenCalledWith(MID2);

    await ReactTestRenderer.act(async () => {
      sheet.props.onBlockUser(fakeConv.lines[0]);
    });
    const blockBtns = alertSpy.mock.calls[1]?.[2] ?? [];
    await ReactTestRenderer.act(async () => {
      blockBtns[1]?.onPress?.();
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    expect(blockUser).toHaveBeenCalledWith('peer');

    // GIF picker -> send GIF
    await pressByLabel(tree, 'Open GIF picker');
    await ReactTestRenderer.act(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
    });
    await pressByLabel(tree, 'Wave GIF');
    expect(fakeConv.send).toHaveBeenCalledWith('', {
      gifSlug: 'wave-gif',
      replyToId: undefined,
    });
  });

  it('tracks typing expiry and sends replyToId + gifSlug through Conversation.send', async () => {
    const socket = {
      send: jest.fn().mockResolvedValue({ id: MID, attachments: [] }),
      sendTyping: jest.fn(),
      close: jest.fn(),
    };
    const api = {
      wsReconnect: { active: true },
      dmKey: jest.fn().mockResolvedValue({ wrappedKey: 'w', keyVersion: 1 }),
      deleteDmMessageResult: jest
        .fn()
        .mockResolvedValueOnce({ ok: false, refusal: { view: 'unavailable' } })
        .mockResolvedValueOnce({ ok: true }),
    } as unknown as ConcordApi;

    const conv = new Conversation(api, 'id' as never, CID, 'me');
    (conv as unknown as { socket: typeof socket; current: number; keyFor: () => Promise<string> }).socket = socket;
    (conv as unknown as { current: number }).current = 1;
    (conv as unknown as { keyFor: () => Promise<string> }).keyFor = async () => 'k';

    // Typing indicator receive + sendTyping
    (conv as unknown as { receiveTyping: (e: unknown) => void }).receiveTyping({
      conversationId: CID,
      userId: 'peer',
      username: 'Alice',
      isTyping: true,
    });
    expect(conv.activeTypers).toEqual(['Alice']);
    (conv as unknown as { receiveTyping: (e: unknown) => void }).receiveTyping({
      conversationId: CID,
      userId: 'peer',
      isTyping: false,
    });
    expect(conv.activeTypers).toEqual([]);
    conv.sendTyping(true);
    expect(socket.sendTyping).toHaveBeenCalledWith(CID, true);

    // send with replyToId + gifSlug
    await conv.send('', { replyToId: MID2, gifSlug: 'happy-cat' });
    expect(socket.send).toHaveBeenCalledWith(
      CID,
      expect.stringContaining('happy-cat'),
      1,
      expect.any(String),
      { replyToId: MID2 },
    );

    // deleteMessage via deleteDmMessageResult
    conv.lines = [{ id: MID, userId: 'me', sender: 'You', text: 'gone' }];
    expect((await conv.deleteMessage(MID)).ok).toBe(false);
    expect(conv.lines).toHaveLength(1);
    expect((await conv.deleteMessage(MID)).ok).toBe(true);
    expect(conv.lines).toHaveLength(0);

    conv.close();
  });
});

describe('#199 PR 2 — ConcordApi message actions & KLIPY search', () => {
  const makeApi = (fetchImpl: jest.Mock) => {
    const api = new ConcordApi(
      'https://api.example.com',
      'machine-1',
      fetchImpl as unknown as typeof fetch,
    );
    (api as unknown as { tokens: { access: string; refresh: string; expiresAt: number } }).tokens = {
      access: 'tok',
      refresh: 'ref',
      expiresAt: Date.now() + 60_000,
    };
    return api;
  };

  it('calls editDmMessage, deleteDmMessage, pinMessage, unpinMessage, and listPins (404 -> [])', async () => {
    const mockFetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({ message: { edited_at: '2026-12-28T12:00:00.000Z' } }),
          { status: 200 },
        );
      }
      if (init?.method === 'DELETE' && url.includes('/dm/conversations/')) {
        return new Response('{}', { status: 200 });
      }
      if (init?.method === 'POST' && url.endsWith('/pin')) {
        return new Response(
          JSON.stringify({ message_id: MID, pinned_at: '2026-12-28T12:00:00.000Z' }),
          { status: 200 },
        );
      }
      if (init?.method === 'DELETE' && url.endsWith('/pin')) {
        return new Response('{}', { status: 200 });
      }
      if (url.endsWith('/pins')) {
        return new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 });
      }
      return new Response('{}', { status: 200 });
    });

    const api = makeApi(mockFetch);
    expect(await api.editDmMessage(CID, MID, 'cipher', 2)).toEqual({
      editedAt: '2026-12-28T12:00:00.000Z',
    });
    await api.deleteDmMessage(CID, MID, { mfaCode: '123456' });
    expect(await api.pinMessage(MID)).toEqual({
      messageId: MID,
      pinnedAt: '2026-12-28T12:00:00.000Z',
    });
    await api.unpinMessage(MID);
    expect(await api.listPins(CID)).toEqual([]);

    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'Too many verification attempts',
          step_up_budget_exhausted: true,
        }),
        { status: 429, headers: { 'Retry-After': '45' } },
      ),
    );
    expect(await api.deleteDmMessageResult(CID, MID)).toEqual({
      ok: false,
      refusal: { view: 'wait', reason: 'verification', retryAfterSeconds: 45 },
    });
  });

  it('proxies trendingGifs/searchGifs URLs and filters invalid slugs', async () => {
    const mockFetch = jest.fn(async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              slug: 'happy-cat',
              title: 'Happy Cat',
              file: { sm: { gif: { url: 'https://cdn.klipy.example/cat.gif', width: 120, height: 90 } } },
            },
            {
              slug: 'bad slug!',
              title: 'Bad',
              file: { sm: { gif: { url: 'https://cdn.klipy.example/bad.gif' } } },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const api = makeApi(mockFetch);
    const trending = await api.trendingGifs(10);
    expect(trending).toEqual([
      {
        slug: 'happy-cat',
        title: 'Happy Cat',
        uri: 'https://api.example.com/api/v1/klipy/media?url=https%3A%2F%2Fcdn.klipy.example%2Fcat.gif',
        width: 120,
        height: 90,
        full: {
          uri: 'https://api.example.com/api/v1/klipy/media?url=https%3A%2F%2Fcdn.klipy.example%2Fcat.gif',
          width: 120,
          height: 90,
        },
      },
    ]);
    expect(await api.searchGifs('   ')).toEqual([]);
    const searched = await api.searchGifs('cat', 10);
    expect(searched).toHaveLength(1);
    expect(searched[0].slug).toBe('happy-cat');
  });

  it('loads GIF categories and skips entries it cannot show', async () => {
    const api = makeApi(
      jest.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: {
                categories: [
                  {
                    category: 'Cats',
                    query: 'cat',
                    preview_url: 'https://cdn.klipy.example/c.gif',
                  },
                  { category: 'Plain', query: 'x', preview_url: 'http://a/b' },
                  { category: 'No query', preview_url: 'https://a/b' },
                  null,
                ],
              },
            }),
            { status: 200 },
          ),
      ),
    );
    expect(await api.gifCategories()).toEqual([
      {
        name: 'Cats',
        query: 'cat',
        uri: 'https://api.example.com/api/v1/klipy/media?url=https%3A%2F%2Fcdn.klipy.example%2Fc.gif',
      },
    ]);
  });

  it('asks for a KLIPY ID only when the privacy setting shares it', async () => {
    const answer = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status });
    const sharing = (on: boolean) =>
      answer({ privacy: { share_personalization_with_gif_provider: on } });

    const off = jest.fn().mockResolvedValue(sharing(false));
    expect(await makeApi(off).klipyCustomerId()).toBeNull();
    expect(off).toHaveBeenCalledTimes(1);

    const on = jest
      .fn()
      .mockResolvedValueOnce(sharing(true))
      .mockResolvedValueOnce(answer({ customer_id: 'cust-1' }));
    expect(await makeApi(on).klipyCustomerId()).toBe('cust-1');

    const failed = jest.fn().mockResolvedValue(answer({}, 500));
    expect(await makeApi(failed).klipyCustomerId()).toBeNull();
  });

  it('loads recent GIFs and reports shares only with valid IDs', async () => {
    const mockFetch = jest.fn(
      async (_url: string) =>
        new Response(
          JSON.stringify({
            data: [
              {
                slug: 'happy-cat',
                file: {
                  sm: { gif: { url: 'https://cdn.klipy.example/cat.gif' } },
                },
              },
            ],
          }),
          { status: 200 },
        ),
    );
    const api = makeApi(mockFetch);
    expect(await api.recentGifs('bad id!')).toEqual([]);
    await api.notifyGifShared('bad slug!');
    expect(mockFetch).not.toHaveBeenCalled();

    expect((await api.recentGifs('cust-1', 5)).map(g => g.slug)).toEqual([
      'happy-cat',
    ]);
    await api.notifyGifShared('happy-cat', { q: ' cat ', customerId: 'cust-1' });
    await api.notifyGifShared('happy-cat');
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
      expect.stringContaining('/klipy/gifs/recent/cust-1?page=1&per_page=5'),
      expect.stringMatching(/\/share\/happy-cat\?customer_id=cust-1&q=cat$/),
      expect.stringMatching(/\/share\/happy-cat$/),
    ]);
  });

  it('treats a server without KLIPY as having no GIFs, and reports other errors', async () => {
    const status = (code: number) =>
      makeApi(jest.fn(async () => new Response('{}', { status: code })));
    const without = status(404);
    expect(await without.trendingGifs()).toEqual([]);
    expect(await without.searchGifs('cat')).toEqual([]);
    expect(await without.gifCategories()).toEqual([]);
    expect(await without.recentGifs('cust-1')).toEqual([]);
    const broken = status(500);
    await expect(broken.gifCategories()).rejects.toBeInstanceOf(ApiError);
    await expect(broken.recentGifs('cust-1')).rejects.toBeInstanceOf(ApiError);
    await expect(broken.notifyGifShared('happy-cat')).resolves.toBeUndefined();
  });
});
