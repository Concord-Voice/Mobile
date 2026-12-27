import ReactTestRenderer from 'react-test-renderer';
import type {
  ConcordApi,
  ReactionPage,
  ReactionUsersPage,
} from '../core/ConcordApi';
import type { ChatLine } from '../state/conversation';
import { ReactionSheet } from '../ui/ReactionSheet';

const MESSAGE: ChatLine = {
  id: '11111111-1111-4111-8111-111111111111',
  userId: 'peer',
  sender: 'Peer',
  text: 'Hello',
  reactions: [{ emoji: '👍', count: 2, me: true }],
  reactionsNextCursor: 'more-symbols',
};

function apiFixture(): ConcordApi {
  return {
    getMessageReactionUsers: jest.fn().mockResolvedValue({
      users: [
        { user_id: 'person-1', username: 'alice', display_name: 'Alice' },
      ],
      nextCursor: 'more-people',
    }),
    getMessageReactionPage: jest.fn().mockResolvedValue({
      reactions: [{ emoji: '🎉', count: 1, me: false }],
      nextCursor: null,
    }),
  } as unknown as ConcordApi;
}

async function renderSheet(api: ConcordApi) {
  let tree: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ReactionSheet visible api={api} message={MESSAGE} onClose={jest.fn()} />,
    );
    await Promise.resolve();
  });
  return tree!;
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, label: string) {
  const button = tree.root.findAll(
    node =>
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(button).toBeDefined();
  await ReactTestRenderer.act(async () => {
    await button.props.onPress();
    await new Promise<void>(resolve => setImmediate(resolve));
  });
}

function texts(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.findAllByType('Text' as never).map(node => {
    const children = node.props.children;
    return Array.isArray(children) ? children.join('') : children;
  });
}

describe('ReactionSheet', () => {
  it('does not fetch people on open and fetches only the selected emoji', async () => {
    const api = apiFixture();
    const tree = await renderSheet(api);
    expect(api.getMessageReactionUsers).not.toHaveBeenCalled();
    await press(tree, '👍, 2 reactions, you reacted');
    expect(api.getMessageReactionUsers).toHaveBeenCalledWith(
      MESSAGE.id,
      '👍',
      undefined,
      expect.objectContaining({ aborted: false }),
    );
    expect(
      tree.root
        .findAllByType('Text' as never)
        .map(node => String(node.props.children))
        .join('|'),
    ).toContain('Alice');
  });

  it('uses independent explicit people and symbol continuation controls', async () => {
    const api = apiFixture();
    const tree = await renderSheet(api);
    await press(tree, 'More emoji');
    expect(api.getMessageReactionPage).toHaveBeenCalledWith(
      MESSAGE.id,
      'more-symbols',
      expect.objectContaining({ aborted: false }),
    );
    await press(tree, '👍, 2 reactions, you reacted');
    await press(tree, 'Load more reactions');
    expect(api.getMessageReactionUsers).toHaveBeenLastCalledWith(
      MESSAGE.id,
      '👍',
      'more-people',
      expect.objectContaining({ aborted: false }),
    );
  });

  it('keeps the first people page during a failed continuation and retries the same cursor', async () => {
    const api = apiFixture();
    const read = jest.mocked(api.getMessageReactionUsers);
    const tree = await renderSheet(api);
    await press(tree, '👍, 2 reactions, you reacted');
    await press(tree, '👍, 2 reactions, you reacted');
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRejectedValueOnce(new Error('Try again shortly.'));
    await press(tree, 'Load more reactions');
    expect(texts(tree)).toEqual(
      expect.arrayContaining(['Alice', 'Try again shortly.']),
    );
    read.mockResolvedValueOnce({
      users: [
        { user_id: 'person-1', username: 'alice' },
        { user_id: 'person-2', username: 'bob' },
      ],
      nextCursor: null,
    });
    await press(tree, 'Retry reactions');
    expect(read.mock.calls.map(call => call[2])).toEqual([
      undefined,
      'more-people',
      'more-people',
    ]);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Alice', 'bob']));
    expect(texts(tree)).not.toContain('alice');
    expect(texts(tree)).not.toContain('Try again shortly.');
    expect(texts(tree)).not.toContain('Load more');
  });

  it('rejects a repeated people cursor without appending the refused page', async () => {
    const api = apiFixture();
    const tree = await renderSheet(api);
    await press(tree, '👍, 2 reactions, you reacted');
    jest.mocked(api.getMessageReactionUsers).mockResolvedValueOnce({
      users: [{ user_id: 'person-2', username: 'bob' }],
      nextCursor: 'more-people',
    });
    await press(tree, 'Load more reactions');
    expect(texts(tree)).toContain('Reaction list did not advance.');
    expect(texts(tree)).not.toContain('bob');
    expect(texts(tree)).toContain('Alice');
  });

  it('retries the first people read and announces an empty eligible list', async () => {
    const api = apiFixture();
    const read = jest.mocked(api.getMessageReactionUsers);
    read
      .mockRejectedValueOnce(null)
      .mockResolvedValueOnce({ users: [], nextCursor: null });
    const tree = await renderSheet(api);
    await press(tree, '👍, 2 reactions, you reacted');
    expect(texts(tree)).toContain('Could not load reactions');
    await press(tree, 'Retry reactions');
    expect(read.mock.calls.map(call => call[2])).toEqual([
      undefined,
      undefined,
    ]);
    expect(texts(tree)).toContain('No eligible reactions to show.');
    expect(texts(tree)).not.toContain('Retry');
  });

  it('retries a failed emoji page and stops cyclic continuations before publishing rows', async () => {
    const api = apiFixture();
    const read = jest.mocked(api.getMessageReactionPage);
    read.mockRejectedValueOnce(null).mockResolvedValueOnce({
      reactions: [{ emoji: '🎉', count: 1, me: false }],
      nextCursor: 'more-symbols',
    });
    const tree = await renderSheet(api);
    await press(tree, 'More emoji');
    expect(texts(tree)).toContain('Could not load more emoji');
    await press(tree, 'Retry reactions');
    expect(texts(tree)).toContain('Emoji list did not advance.');
    expect(texts(tree)).not.toContain('🎉 1');
    await press(tree, 'Retry reactions');
    expect(texts(tree)).toContain('🎉 1');
    expect(read.mock.calls.map(call => call[1])).toEqual([
      'more-symbols',
      'more-symbols',
      'more-symbols',
    ]);
    expect(api.getMessageReactionUsers).not.toHaveBeenCalled();
  });

  it('marks the loading selection busy and discards users from a previous emoji', async () => {
    const api = apiFixture();
    const read = jest.mocked(api.getMessageReactionUsers);
    let finish!: (value: ReactionUsersPage) => void;
    read.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const tree = await renderSheet(api);
    await press(tree, 'More emoji');
    await press(tree, '👍, 2 reactions, you reacted');
    expect(
      tree.root.findByProps({
        accessibilityLabel: '👍, 2 reactions, you reacted',
      }).props.accessibilityState,
    ).toEqual({ selected: true, busy: true });
    expect(texts(tree)).toContain('Loading reactions…');
    await press(tree, '🎉, 1 reactions');
    expect(read.mock.calls[0][3]?.aborted).toBe(true);
    await ReactTestRenderer.act(async () => {
      finish({
        users: [{ user_id: 'person-3', username: 'late' }],
        nextCursor: null,
      });
    });
    expect(texts(tree)).not.toContain('late');
    expect(texts(tree)).toContain('Alice');
    expect(
      tree.root.findByProps({ accessibilityLabel: '🎉, 1 reactions' }).props
        .accessibilityState,
    ).toEqual({ selected: true, busy: false });
  });

  it('cancels an in-flight symbol read on a live message replacement', async () => {
    const api = apiFixture();
    let finish!: (value: ReactionPage) => void;
    const read = jest.mocked(api.getMessageReactionPage);
    read.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const tree = await renderSheet(api);
    await press(tree, 'More emoji');
    await press(tree, '👍, 2 reactions, you reacted');
    expect(api.getMessageReactionUsers).not.toHaveBeenCalled();
    const replacement = {
      ...MESSAGE,
      reactions: [{ emoji: '🌈', count: 2, me: false }],
      reactionsNextCursor: null,
    };
    await ReactTestRenderer.act(async () => {
      tree.update(
        <ReactionSheet
          visible
          api={api}
          message={replacement}
          onClose={jest.fn()}
        />,
      );
    });
    expect(read.mock.calls[0][2]?.aborted).toBe(true);
    await ReactTestRenderer.act(async () => {
      finish({
        reactions: [{ emoji: '🎉', count: 1, me: false }],
        nextCursor: null,
      });
    });
    expect(texts(tree)).toContain('🌈 2');
    expect(texts(tree)).not.toContain('🎉 1');
    expect(texts(tree)).not.toContain('More emoji');
  });
});
