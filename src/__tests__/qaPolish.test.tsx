import React from 'react';
import { Image, ScrollView } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ReactTestRenderer from 'react-test-renderer';
import { ConcordApi } from '../core/ConcordApi';
import { useSession } from '../state/session';
import { type DMConversation, useDMStore } from '../stores/dmStore';
import { useFriendStore } from '../stores/friendStore';
import { useMemberStore } from '../stores/memberStore';
import { sanitizeProfileImageUrl, useProfileStore } from '../stores/profileStore';
import { resetAllStores } from '../stores/resetAll';
import { FriendsView } from '../ui/FriendsView';
import { resolveConversationAvatar } from '../ui/MessagesTab';
import { YouTab } from '../ui/YouTab';
import { describeMessagePreview, formatMessagePreview, truncateSenderName } from '../utils/messagePreview';
import { wrapGifEnvelope } from '../utils/gifEnvelope';

const AVATAR_UUID = '11111111-1111-4111-8111-111111111111';
const SERVER_ICON_UUID = '22222222-2222-4222-8222-222222222222';
const BANNER_UUID = '33333333-3333-4333-8333-333333333333';
const ORIGIN = 'https://api.concordvoice.chat';

const initialSessionState = useSession.getState();

afterEach(() => {
  resetAllStores();
  useSession.setState(initialSessionState, true);
});

describe('iOS QA polish regressions', () => {
  it('allows safe raster data URLs and blocks SVG data URLs', () => {
    expect(
      sanitizeProfileImageUrl('data:image/png;base64,iVBORw0KGgo='),
    ).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(
      sanitizeProfileImageUrl('data:image/webp;base64,UklGRg=='),
    ).toBe('data:image/webp;base64,UklGRg==');
    expect(
      sanitizeProfileImageUrl('data:image/svg+xml;base64,PHN2Zz4='),
    ).toBeUndefined();
    expect(
      sanitizeProfileImageUrl('data:text/html;base64,PHNjcmlwdD4='),
    ).toBeUndefined();
  });

  it('flags protected same-origin /api/v1/media/* URLs for authenticated fetch only', () => {
    const api = new ConcordApi(ORIGIN, 'machine-1', jest.fn());
    expect(
      api.isProtectedIdentityMediaUrl(`${ORIGIN}/api/v1/media/avatars/${AVATAR_UUID}`),
    ).toBe(true);
    expect(
      api.isProtectedIdentityMediaUrl(`${ORIGIN}/api/v1/media/server-icons/${SERVER_ICON_UUID}`),
    ).toBe(true);
    expect(
      api.isProtectedIdentityMediaUrl(`${ORIGIN}/api/v1/media/banners/${BANNER_UUID}`),
    ).toBe(true);
    expect(
      api.isProtectedIdentityMediaUrl(`${ORIGIN}/api/v1/media/avatars/${AVATAR_UUID}?x=1`),
    ).toBe(false);
    expect(
      api.isProtectedIdentityMediaUrl(`https://evil.example/api/v1/media/avatars/${AVATAR_UUID}`),
    ).toBe(false);
  });

  it('formats KLIPY GIF envelopes and attachments cleanly without raw JSON', () => {
    const gifEnvelope = wrapGifEnvelope('', 'happy-cat');
    expect(describeMessagePreview({ content: gifEnvelope })).toEqual({
      kind: 'gif',
      phrase: 'a GIF',
      suffix: 'GIF',
    });
    expect(formatMessagePreview({ content: gifEnvelope })).toBe('GIF');

    const captionedGif = wrapGifEnvelope('Look at this', 'happy-cat');
    expect(describeMessagePreview({ content: captionedGif })).toEqual({
      kind: 'text',
      text: 'Look at this',
      phrase: 'a GIF',
      suffix: 'GIF',
    });

    expect(
      describeMessagePreview({
        content: '',
        attachmentType: 'file',
        attachmentMime: 'application/pdf',
      }),
    ).toEqual({
      kind: 'attachment',
      phrase: 'a Doc',
      suffix: 'Doc',
    });

    expect(truncateSenderName('Alice', 0)).toBe('');
    expect(truncateSenderName('A\u202EBob', 10)).toBe('ABob');
  });

  it('resolves 1:1 DM peer avatar from participant or friend store', () => {
    const conv: DMConversation = {
      id: 'c-1',
      isGroup: false,
      isPersonal: false,
      name: null,
      participants: [
        { userId: 'me', username: 'me', role: 'member' },
        { userId: 'peer', username: 'bob', avatarUrl: 'https://cdn.example/bob.png', colorScheme: 'fox', role: 'member' },
      ],
      lastMessage: null,
      lastMessageDeferred: false,
      unreadCount: 0,
      createdAt: '2026-12-29T00:00:00Z',
    };
    expect(resolveConversationAvatar(conv, 'me', null, [])).toEqual({
      imageUrl: 'https://cdn.example/bob.png',
      colorScheme: 'fox',
    });

    // Falls back to friend store when participant omits avatarUrl.
    const convNoAvatar: DMConversation = {
      ...conv,
      participants: [
        { userId: 'me', username: 'me', role: 'member' },
        { userId: 'peer', username: 'bob', role: 'member' },
      ],
    };
    expect(
      resolveConversationAvatar(convNoAvatar, 'me', null, [
        {
          userId: 'peer',
          username: 'bob',
          avatarUrl: 'https://cdn.example/friend-bob.png',
          status: 'online',
        },
      ]),
    ).toEqual({
      imageUrl: 'https://cdn.example/friend-bob.png',
      colorScheme: undefined,
    });
  });

  it('defaults FriendsView to All tab and keeps the sub-tab ScrollView non-growing', async () => {
    useFriendStore.getState().setFriends([
      { userId: 'u-off', username: 'offline_bob', displayName: 'Offline Bob', status: 'offline' },
    ]);
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <SafeAreaProvider>
          <FriendsView onOpenConversation={jest.fn()} />
        </SafeAreaProvider>,
      );
      await Promise.resolve();
    });
    const allTab = tree.root.findAll(
      n => n.props.accessibilityRole === 'tab' && n.props.accessibilityState?.selected === true,
    )[0];
    expect(allTab).toBeDefined();
    expect(JSON.stringify(tree.toJSON())).toContain('Offline Bob');

    const chipScroll = tree.root.findAllByType(ScrollView)[0];
    expect(chipScroll.props.style).toMatchObject({ flexGrow: 0, flexShrink: 0 });
    await ReactTestRenderer.act(async () => {
      tree.unmount();
    });
  });

  it('overlays cached presence snapshot onto newly hydrated server members', () => {
    const store = useMemberStore.getState();
    store.applyPresenceSnapshot(new Map([['u-1', 'online'], ['u-2', 'dnd']]), true);
    store.setMembers('srv-1', [
      { userId: 'u-1', username: 'alice', status: 'offline', roles: [] },
      { userId: 'u-2', username: 'bob', status: 'offline', roles: [] },
      { userId: 'u-3', username: 'carol', status: 'offline', roles: [] },
    ]);
    const members = useMemberStore.getState().membersByServer.get('srv-1') ?? [];
    expect(members.map(m => [m.userId, m.status])).toEqual([
      ['u-1', 'online'],
      ['u-2', 'dnd'],
      ['u-3', 'offline'],
    ]);
  });

  it('renders user profile banner on YouTab and keeps Theme in Appearance settings', async () => {
    useProfileStore.getState().setProfile({
      id: 'me',
      email: 'me@example.test',
      username: 'mark',
      displayName: 'Mark',
      avatarUrl: 'https://cdn.example/avatar.png',
      headerImageUrl: 'https://cdn.example/banner.png',
      emailVerified: true,
    });
    useDMStore.getState();
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(<YouTab />);
      await Promise.resolve();
    });
    const bannerImg = tree.root
      .findAllByType(Image)
      .find(img => img.props.accessibilityLabel === 'Mark profile banner');
    expect(bannerImg?.props.source).toEqual({ uri: 'https://cdn.example/banner.png' });
    expect(JSON.stringify(tree.toJSON())).not.toContain('MESSAGE DENSITY');
    expect(JSON.stringify(tree.toJSON())).toContain('Appearance');
    await ReactTestRenderer.act(async () => {
      tree.unmount();
    });
  });
});
