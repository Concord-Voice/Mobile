/* eslint-env jest */
import ReactTestRenderer from 'react-test-renderer';
import { parseKeyVersion } from '../src/state/conversation';
import {
  DARK_NEUTRAL_BACKDROP,
  LIGHT_NEUTRAL_BACKDROP,
  analyzeRgbaBuffer,
  pickContrastingNeutralBackdrop,
} from '../src/utils/colorMath';
import { searchLocalInMemory } from '../src/utils/localSearch';
import {
  extractHtmlMetadata,
  sniffImageMagicBytes,
} from '../src/utils/linkPreviewHtml';
import {
  matchMediaProvider,
  parseOembedPayload,
} from '../src/utils/linkPreviewProviders';
import {
  buildMobilePreviewHeaders,
  fetchMobileLinkPreview,
} from '../src/services/linkPreviewService';
import { extractPreviewUrls } from '../src/ui/components/LinkPreviewList';
import { GifPickerSheet } from '../src/ui/components/GifPickerSheet';
import { Avatar } from '../src/ui/components/Avatar';
import { useLinkPreviewStore } from '../src/stores/linkPreviewStore';
import { useSavedGifsStore } from '../src/stores/savedGifsStore';
import type { ConcordApi } from '../src/core/ConcordApi';

describe('QA Round 2 regressions', () => {
  beforeEach(() => {
    useLinkPreviewStore.getState().clearCache();
    useSavedGifsStore.getState().reset();
  });

  test('parseKeyVersion handles string, number, null, and rejects invalid', () => {
    expect(parseKeyVersion(null)).toBeNull();
    expect(parseKeyVersion(undefined)).toBeNull();
    expect(parseKeyVersion('1')).toBe(1);
    expect(parseKeyVersion('42')).toBe(42);
    expect(parseKeyVersion(3)).toBe(3);
    expect(() => parseKeyVersion('0')).toThrow();
    expect(() => parseKeyVersion('abc')).toThrow();
    expect(() => parseKeyVersion(0)).toThrow();
  });

  test('searchLocalInMemory hides voice-linked text channels', () => {
    const server = {
      id: 'srv-1',
      name: 'Alpha',
      owner_id: 'u-1',
      role: 'member' as const,
      member_count: 1,
      online_count: 1,
      allow_embedded_content: true,
      created_at: '',
      updated_at: '',
    };
    const channels = [
      {
        id: 'ch-normal',
        server_id: 'srv-1',
        name: 'general-chat',
        type: 'text' as const,
        position: 0,
        created_at: '',
        updated_at: '',
      },
      {
        id: 'ch-linked',
        server_id: 'srv-1',
        name: 'voice-chat-hidden',
        type: 'text' as const,
        linked_voice_channel_id: 'vc-1',
        position: 1,
        created_at: '',
        updated_at: '',
      },
    ];
    const results = searchLocalInMemory('chat', {
      friends: [],
      conversations: [],
      servers: [server],
      channelsByServer: new Map([['srv-1', channels]]),
      messagesByScope: new Map(),
      selfUserId: 'u-1',
    });
    expect(results.channels.map(c => c.id)).toEqual(['channel:ch-normal']);
  });

  test('WCAG neutral backdrop picks light for dark transparent logo and dark for light logo', () => {
    expect(pickContrastingNeutralBackdrop({ r: 10, g: 12, b: 16 }, true)).toBe(
      LIGHT_NEUTRAL_BACKDROP,
    );
    expect(
      pickContrastingNeutralBackdrop({ r: 245, g: 245, b: 245 }, true),
    ).toBe(DARK_NEUTRAL_BACKDROP);
    expect(
      pickContrastingNeutralBackdrop({ r: 10, g: 12, b: 16 }, false),
    ).toBeNull();

    const darkLogo = new Uint8Array([0, 0, 0, 0, 10, 10, 10, 255]);
    expect(analyzeRgbaBuffer(darkLogo)).toBe(LIGHT_NEUTRAL_BACKDROP);
    const opaque = new Uint8Array([10, 10, 10, 255, 250, 250, 250, 255]);
    expect(analyzeRgbaBuffer(opaque)).toBeNull();
  });

  test('Avatar uses neutral background (not accent magenta) when image is present', async () => {
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      renderer = ReactTestRenderer.create(
        <Avatar
          name="Test Server"
          imageUrl="https://cdn.example.com/icon.png"
          colorScheme="pink"
        />,
      );
    });
    const views = renderer.root.findAllByType('View' as never);
    const hasAccentMagenta = views.some(v =>
      JSON.stringify(v.props?.style ?? {}).includes('#fa709a'),
    );
    expect(hasAccentMagenta).toBe(false);
    await ReactTestRenderer.act(async () => {
      renderer.unmount();
    });
  });

  test('linkPreviewHtml extracts OG tags and same-domain mobile alternate URL', () => {
    const html = `
      <html><head>
        <meta property="og:title" content="Hello &amp; World" />
        <meta property="og:description" content="Mobile article" />
        <meta property="og:image" content="/thumb.png" />
        <link rel="alternate" media="only screen and (max-width: 640px)" href="https://m.example.com/article" />
      </head><body></body></html>
    `;
    const meta = extractHtmlMetadata(html, 'https://example.com/article');
    expect(meta.title).toBe('Hello & World');
    expect(meta.description).toBe('Mobile article');
    expect(meta.imageUrl).toBe('https://example.com/thumb.png');
    expect(meta.mobileUrl).toBe('https://m.example.com/article');

    const crossDomainHtml = `
      <head>
        <link rel="alternate" media="handheld" href="https://evil.other/article" />
      </head>
    `;
    expect(
      extractHtmlMetadata(crossDomainHtml, 'https://example.com/article')
        .mobileUrl,
    ).toBeNull();
  });

  test('sniffImageMagicBytes detects PNG and rejects unknown bytes', () => {
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
    ]);
    expect(sniffImageMagicBytes(png)).toBe('image/png');
    expect(sniffImageMagicBytes(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  test('matchMediaProvider and parseOembedPayload recognize YouTube', () => {
    const matched = matchMediaProvider(new URL('https://youtu.be/dQw4w9WgXcQ'));
    expect(matched?.provider).toBe('youtube');
    const parsed = parseOembedPayload(
      {
        title: 'Demo Video',
        author_name: 'Author',
        provider_name: 'YouTube',
        thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      },
      'YouTube',
    );
    expect(parsed?.title).toBe('Demo Video');
    expect(parsed?.authorName).toBe('Author');
  });

  test('buildMobilePreviewHeaders sends mobile client hints', () => {
    const headers = buildMobilePreviewHeaders('text/html');
    expect(headers['Sec-CH-UA-Mobile']).toBe('?1');
    expect(headers['User-Agent']).toContain('Mobile');
    expect(headers['User-Agent']).toContain('ConcordVoiceLinkPreview/1.0');
  });

  test('fetchMobileLinkPreview strips tracking params and re-checks redirect policy', async () => {
    const seenUrls: string[] = [];
    const res = await fetchMobileLinkPreview({
      url: 'https://example.com/post?utm_source=x&fbclid=123&keep=1',
      trigger: 'auto',
      policy: {
        mode: 'allow_exceptions',
        allowDomains: ['example.com'],
        denyDomains: [],
        stripTrackingParams: true,
      },
      hopFn: async url => {
        seenUrls.push(url);
        return {
          status: 302,
          location: 'https://untrusted.example/final',
          contentType: 'text/html',
          bodyBase64: '',
          truncated: false,
        };
      },
    });
    expect(seenUrls[0]).toBe('https://example.com/post?keep=1');
    expect(res).toEqual({ ok: false, reason: 'policy_denied' });
  });

  test('extractPreviewUrls ignores code blocks and caps at 3 unique URLs', () => {
    const text = [
      '`https://code.example.com/ignore`',
      '```',
      'https://fence.example.com/ignore',
      '```',
      'https://a.example.com https://a.example.com https://b.example.com https://c.example.com https://d.example.com',
    ].join('\n');
    expect(extractPreviewUrls(text).map(u => u.hostname)).toEqual([
      'a.example.com',
      'b.example.com',
      'c.example.com',
    ]);
  });

  test('GifPickerSheet matches KLIPY branding and sends with share notification', async () => {
    const notifyGifShared = jest.fn().mockResolvedValue(undefined);
    const onSelect = jest.fn();
    const onClose = jest.fn();
    const fakeApi = {
      trendingGifs: jest.fn().mockResolvedValue([
        {
          slug: 'happy-cat',
          title: 'Happy Cat',
          uri: 'https://api.example/klipy/media?url=x',
        },
      ]),
      searchGifs: jest.fn().mockResolvedValue([]),
      gifCategories: jest.fn().mockResolvedValue([]),
      klipyCustomerId: jest.fn().mockResolvedValue(null),
      mediaSource: jest
        .fn()
        .mockResolvedValue({ uri: 'https://api.example/klipy/media?url=x' }),
      notifyGifShared,
    } as unknown as ConcordApi;

    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      renderer = ReactTestRenderer.create(
        <GifPickerSheet
          visible
          api={fakeApi}
          onSelect={onSelect}
          onClose={onClose}
        />,
      );
    });
    const allText = renderer.root
      .findAllByType('Text' as never)
      .map(t => t.props.children)
      .flat()
      .join('|');
    expect(allText).toContain('Powered by');
    expect(allText).toContain('Trending');
    expect(allText).toContain('Categories');
    expect(allText).toContain('Saved');

    const input = renderer.root.findByProps({ placeholder: 'Search KLIPY' });
    expect(input).toBeTruthy();
    const logo = renderer.root.findByProps({ accessibilityLabel: 'KLIPY' });
    expect(logo).toBeTruthy();

    const gifBtn = renderer.root.findByProps({
      accessibilityLabel: 'Happy Cat',
    });
    await ReactTestRenderer.act(async () => {
      gifBtn.props.onPress();
    });
    expect(onSelect).toHaveBeenCalledWith('happy-cat');
    expect(onClose).toHaveBeenCalled();
    expect(notifyGifShared).toHaveBeenCalledWith('happy-cat', {
      q: undefined,
      customerId: null,
    });
    await ReactTestRenderer.act(async () => {
      renderer.unmount();
    });
  });
});
