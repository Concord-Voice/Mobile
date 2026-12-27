import ReactTestRenderer from 'react-test-renderer';
import type { ConcordApi } from '../core/ConcordApi';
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
});
