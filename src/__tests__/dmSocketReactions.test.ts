import { DmSocket, type SocketLike } from '../core/DmSocket';
import { WebSocketEventSchema } from '../protocol/wsEvents';

const conversation = '11111111-1111-4111-8111-111111111111';
const message = '22222222-2222-4222-8222-222222222222';
const actor = '33333333-3333-4333-8333-333333333333';
const summary = { emoji: '👍', count: 3, me: true };
const payload = {
  message_id: message,
  emoji: summary.emoji,
  user_id: actor,
  reaction_summary: summary,
};

async function open() {
  const wire: SocketLike = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: jest.fn(),
    close: jest.fn(),
  };
  const pending = DmSocket.open('wss://fixture.invalid', () => wire);
  wire.onopen?.();
  const socket = await pending;
  const onReaction = jest.fn();
  const onMessageDeleted = jest.fn();
  socket.onReaction = onReaction;
  socket.onMessageDeleted = onMessageDeleted;
  const receive = wire.onmessage!;
  const emit = (type: string, data: unknown) =>
    receive({ data: JSON.stringify({ type, data }) });
  return { socket, onReaction, onMessageDeleted, emit };
}

test.each([
  { conversation_id: conversation },
  { channel_id: conversation },
  { conversation_id: conversation, channel_id: conversation },
])('accepts one unambiguous DM scope %j', async scope => {
  const { socket, onReaction, emit } = await open();
  const frame = {
    type: 'message_reaction_added',
    data: { ...payload, ...scope },
  };
  expect(WebSocketEventSchema.safeParse(frame).success).toBe(true);
  emit(frame.type, frame.data);
  expect(onReaction).toHaveBeenCalledWith({
    messageId: message,
    conversationId: conversation,
    userId: actor,
    emoji: '👍',
    action: 'added',
    reaction: summary,
  });
  socket.close();
});

test('retains custom emoji metadata without forwarding legacy reactor identities', async () => {
  const { socket, onReaction, emit } = await open();
  const custom = {
    id: message,
    name: 'wave',
    is_animated: true,
    server_id: actor,
    url: '/wave',
  };
  emit('message_reaction_removed', {
    ...payload,
    conversation_id: conversation,
    reaction_summary: {
      ...summary,
      custom_emoji: { ...custom, extra: 'ignored' },
      users: [{ user_id: actor, username: 'example' }],
    },
  });
  expect(onReaction.mock.calls[0][0]).toMatchObject({ action: 'removed' });
  expect(onReaction.mock.calls[0][0].reaction).toEqual({
    ...summary,
    customEmoji: custom,
  });
  socket.close();
});

test.each([null, undefined])(
  'distinguishes collapsed from absent reaction payloads (%j)',
  async reaction => {
    const { socket, onReaction, emit } = await open();
    emit('message_reaction_removed', {
      ...payload,
      channel_id: conversation,
      reaction_summary: reaction,
    });
    expect(onReaction).toHaveBeenCalledTimes(1);
    expect(onReaction.mock.calls[0][0].reaction).toBe(reaction);
    socket.close();
  },
);

test.each([
  ['missing scope', {}],
  [
    'disagreeing aliases',
    { channel_id: message, conversation_id: conversation },
  ],
  ['malformed scope', { conversation_id: 'bad' }],
  ['empty symbol', { conversation_id: conversation, emoji: '' }],
  [
    'wrong summary symbol',
    {
      conversation_id: conversation,
      reaction_summary: { ...summary, emoji: '🤔' },
    },
  ],
  [
    'negative count',
    {
      conversation_id: conversation,
      reaction_summary: { ...summary, count: -1 },
    },
  ],
  [
    'invalid custom metadata',
    {
      conversation_id: conversation,
      reaction_summary: { ...summary, custom_emoji: { is_animated: 'yes' } },
    },
  ],
])('drops events with %s before dispatch', async (_reason, changes) => {
  const { socket, onReaction, emit } = await open();
  const frame = {
    type: 'message_reaction_added',
    data: { ...payload, ...changes },
  };
  expect(WebSocketEventSchema.safeParse(frame).success).toBe(false);
  emit(frame.type, frame.data);
  expect(onReaction).not.toHaveBeenCalled();
  socket.close();
});

test('validates DM deletions and detaches both event listeners on close', async () => {
  const { socket, onReaction, onMessageDeleted, emit } = await open();
  const data = { conversation_id: conversation, id: message };
  emit('dm_message_delete', { ...data, id: 'not-a-uuid' });
  emit('dm_message_delete', { ...data, channel_id: actor });
  emit('dm_message_delete', data);
  expect(onMessageDeleted).toHaveBeenCalledWith({
    messageId: message,
    conversationId: conversation,
  });
  socket.close();
  expect(socket.onMessageDeleted).toBeNull();
  expect(socket.onReaction).toBeNull();
  emit('dm_message_delete', data);
  emit('message_reaction_added', { ...payload, conversation_id: conversation });
  expect(onMessageDeleted).toHaveBeenCalledTimes(1);
  expect(onReaction).not.toHaveBeenCalled();
});

test('reaction events cannot satisfy or interfere with a pending send acknowledgement', async () => {
  const { socket, emit, onReaction } = await open();
  const sent = socket.send(conversation, 'fixture', 1, 'outgoing');
  emit('message_reaction_added', { ...payload, conversation_id: conversation });
  emit('dm_message_ack', { id: message, nonce: 'outgoing' });
  await expect(sent).resolves.toEqual({ id: message, attachments: [] });
  expect(onReaction).toHaveBeenCalledTimes(1);
  socket.close();
});
