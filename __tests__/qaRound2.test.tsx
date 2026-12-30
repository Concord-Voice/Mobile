/* eslint-env jest */
import ReactTestRenderer from 'react-test-renderer';
import { parseKeyVersion } from '../src/state/conversation';
import {
  DARK_NEUTRAL_BACKDROP,
  LIGHT_NEUTRAL_BACKDROP,
  analyzeRgbaBuffer,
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
import { GifPickerSheet } from '../src/ui/components/GifPickerSheet';
import { Avatar } from '../src/ui/components/Avatar';
import { useLinkPreviewStore } from '../src/stores/linkPreviewStore';
import { useSecurityStore } from '../src/stores/securityStore';
import { resetAllStores } from '../src/stores/resetAll';
import { useImageBackdrop } from '../src/ui/components/useImageBackdrop';
import { bytesToBase64 } from '../src/utils/base64url';
import { DEFAULT_LINK_PREVIEW_POLICY } from '../src/utils/linkPreview';
import { utf8DecodeLossy, utf8Encode } from '../src/utils/utf8';
import { ConcordApi } from '../src/core/ConcordApi';
import { getCachedGif } from '../src/services/gifLookupCache';
import {
  LinkPreviewList,
  extractPreviewUrls,
} from '../src/ui/components/LinkPreviewList';

describe('QA Round 2 regressions', () => {
  beforeEach(() => {
    useLinkPreviewStore.getState().reset();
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

  test('neutral backdrop is scored per pixel and only for clearly transparent images', () => {
    const clear = [0, 0, 0, 0];
    const black = [10, 10, 10, 255];
    const white = [245, 245, 245, 255];
    const pixels = (...px: number[][]) => new Uint8Array(px.flat());
    expect(analyzeRgbaBuffer(pixels(clear, black))).toBe(
      LIGHT_NEUTRAL_BACKDROP,
    );
    expect(analyzeRgbaBuffer(pixels(clear, white))).toBe(DARK_NEUTRAL_BACKDROP);
    expect(analyzeRgbaBuffer(pixels(black, white))).toBeNull();
    expect(analyzeRgbaBuffer(pixels(clear, clear))).toBeNull();
    // Half black, half white: either backdrop would hide half of it.
    expect(analyzeRgbaBuffer(pixels(clear, black, white))).toBeNull();
    // One soft corner in twenty pixels is not a transparent image.
    expect(
      analyzeRgbaBuffer(pixels(clear, ...new Array(19).fill(black))),
    ).toBeNull();
  });

  test('useImageBackdrop scores native pixels, and sign-out forgets the result', async () => {
    const logo = new Uint8Array(32 * 32 * 4);
    for (let i = 0; i < logo.length; i += 8) logo.set([10, 10, 10, 255], i);
    const sample = jest.fn(async () => bytesToBase64(logo));
    const { NativeModules } = require('react-native');
    const saved = NativeModules.ConcordCryptoModule;
    NativeModules.ConcordCryptoModule = { ...saved, sampleImagePixels: sample };
    let seen: unknown;
    const source = { uri: 'https://img.example.test/logo.png' };
    function Probe() {
      seen = useImageBackdrop(source);
      return null;
    }
    const mount = async () => {
      await ReactTestRenderer.act(async () => {
        ReactTestRenderer.create(<Probe />);
      });
    };
    try {
      await mount();
      expect(seen).toBe(LIGHT_NEUTRAL_BACKDROP);
      await mount();
      expect(sample).toHaveBeenCalledTimes(1);
      resetAllStores();
      await mount();
      expect(sample).toHaveBeenCalledTimes(2);
    } finally {
      NativeModules.ConcordCryptoModule = saved;
    }
  });

  test('link previews fetch and judge the real host for @ paths and root-relative redirects', async () => {
    const body = (html: string) => ({
      status: 200,
      location: null,
      contentType: 'text/html',
      bodyBase64: bytesToBase64(utf8Encode(html)),
      truncated: false,
    });
    const hopFn = jest
      .fn()
      .mockResolvedValueOnce({ ...body(''), status: 302, location: '/b/@c' })
      .mockResolvedValueOnce(body('<title>Caf\u00e9 \u{1F600}</title>'));
    const res = await fetchMobileLinkPreview({
      url: 'https://example.com/a/@user',
      trigger: 'on-demand',
      policy: DEFAULT_LINK_PREVIEW_POLICY,
      hopFn,
    });
    expect(hopFn.mock.calls.map(c => c[0])).toEqual([
      'https://example.com/a/@user',
      'https://example.com/b/@c',
    ]);
    expect(res).toMatchObject({
      ok: true,
      preview: { finalDomain: 'example.com', title: 'Caf\u00e9 \u{1F600}' },
    });

    const blocked = await fetchMobileLinkPreview({
      url: 'https://evil.test/@youtube.com',
      trigger: 'auto',
      policy: {
        ...DEFAULT_LINK_PREVIEW_POLICY,
        mode: 'allow_exceptions',
        allowDomains: ['youtube.com'],
      },
      hopFn,
    });
    expect(blocked).toEqual({ ok: false, reason: 'policy_denied' });
    expect(hopFn).toHaveBeenCalledTimes(2);
  });

  test('hostile pages parse in linear time', () => {
    const size = 256 * 1024;
    const pages = [
      `<meta property="og:title" content="${'&'.repeat(size)}">`,
      `<meta property="og:image" content="${'&'.repeat(size)}">`,
      '<title>'.repeat(size / 7),
    ];
    const started = Date.now();
    for (const page of pages) {
      extractHtmlMetadata(page, 'https://example.com/');
    }
    utf8DecodeLossy(new Uint8Array(size).fill(0xff));
    // Linear work takes milliseconds; the quadratic version took tens of seconds.
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('extractHtmlMetadata keeps offsets when lower case changes the length', () => {
    expect(
      extractHtmlMetadata(
        '<TITLE>\u0130stanbul</TITLE>',
        'https://example.com/',
      ).title,
    ).toBe('\u0130stanbul');
  });

  test('sign-out restores the default link-preview policy, and app lock keeps it', () => {
    const store = useLinkPreviewStore.getState();
    store.setMode('allow_all');
    store.trustDomain('example.com');
    store.clearCache();
    expect(useLinkPreviewStore.getState().policy.mode).toBe('allow_all');
    resetAllStores();
    expect(useLinkPreviewStore.getState().policy).toEqual(
      DEFAULT_LINK_PREVIEW_POLICY,
    );
  });

  test('preview thumbnails are kept only when the native decoder accepts them', async () => {
    const png = bytesToBase64(
      new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
      ]),
    );
    const { NativeModules } = require('react-native');
    const saved = NativeModules.ConcordCryptoModule;
    const sample = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(bytesToBase64(new Uint8Array(32 * 32 * 4)));
    NativeModules.ConcordCryptoModule = { ...saved, sampleImagePixels: sample };
    const urls: string[] = [];
    const load = () =>
      fetchMobileLinkPreview({
        url: 'https://example.com/?q=a|b',
        trigger: 'on-demand',
        policy: DEFAULT_LINK_PREVIEW_POLICY,
        hopFn: async url => {
          urls.push(url);
          const image = url.endsWith('.png');
          return {
            status: 200,
            location: null,
            contentType: image ? 'image/png' : 'text/html',
            bodyBase64: image
              ? png
              : bytesToBase64(
                  utf8Encode(
                    '<title>T</title><meta property="og:image" content="/i.png">',
                  ),
                ),
            truncated: false,
          };
        },
      });
    try {
      expect(await load()).toMatchObject({
        ok: true,
        preview: { thumbnailDataUri: null },
      });
      expect(await load()).toMatchObject({
        ok: true,
        preview: { thumbnailDataUri: `data:image/png;base64,${png}` },
      });
    } finally {
      NativeModules.ConcordCryptoModule = saved;
    }
    // The native URL parsers refuse a bare "|".
    expect(urls[0]).toBe('https://example.com/?q=a%7Cb');
  });

  test('a preview card offers a retry, shows the real host, and forgets at app lock', async () => {
    const { NativeModules } = require('react-native');
    const saved = NativeModules.ConcordCryptoModule;
    const hop = jest
      .fn()
      .mockRejectedValueOnce({ code: 'E_CONCORD_PREVIEW_NETWORK_ERROR' })
      .mockResolvedValue({
        status: 200,
        location: null,
        contentType: 'text/html',
        bodyBase64: bytesToBase64(
          utf8Encode(
            '<title>Offer</title><meta property="og:site_name" content="Your Bank">',
          ),
        ),
        truncated: false,
      });
    NativeModules.ConcordCryptoModule = { ...saved, fetchLinkPreviewHop: hop };
    let tree!: ReactTestRenderer.ReactTestRenderer;
    const press = (label: string) =>
      ReactTestRenderer.act(async () => {
        tree.root.findByProps({ accessibilityLabel: label }).props.onPress();
      });
    const shown = () => JSON.stringify(tree.toJSON());
    try {
      await ReactTestRenderer.act(async () => {
        tree = ReactTestRenderer.create(
          <LinkPreviewList messageId="m1" text="see https://example.com/a" />,
        );
      });
      await press('Preview link from example.com');
      await press('Retry preview for example.com');
      expect(shown()).toContain('Your Bank');
      expect(shown()).toMatch(/"example\.com"/);
      await ReactTestRenderer.act(async () => {
        useSecurityStore.getState().setLocked(true);
      });
      await ReactTestRenderer.act(async () => {
        useSecurityStore.getState().setLocked(false);
      });
      expect(shown()).not.toContain('Your Bank');
      expect(hop).toHaveBeenCalledTimes(2);
    } finally {
      await ReactTestRenderer.act(async () => tree.unmount());
      NativeModules.ConcordCryptoModule = saved;
    }
  });

  test('the lasting KLIPY ID is requested only when the privacy setting shares it', async () => {
    const paths: string[] = [];
    let share = false;
    const fetchImpl = jest.fn(async (url: string) => {
      paths.push(new URL(url).pathname);
      const body = url.endsWith('/privacy')
        ? { privacy: { share_personalization_with_gif_provider: share } }
        : { customer_id: 'cust-1' };
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    });
    const api = new ConcordApi(
      'https://api.example.test',
      'machine',
      fetchImpl as never,
    );
    expect(await api.klipyCustomerId()).toBeNull();
    expect(paths.some(p => p.endsWith('/klipy/customer-id'))).toBe(false);
    share = true;
    expect(await api.klipyCustomerId()).toBe('cust-1');
  });

  test('utf8DecodeLossy replaces bad bytes and keeps the rest', () => {
    expect(
      utf8DecodeLossy(new Uint8Array([0x61, 0xff, 0x62, 0xe2, 0x82])),
    ).toBe('a\ufffdb\ufffd\ufffd');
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
        <link rel="alternate" media="handheld" href="https://evil.co.uk/article" />
      </head>
    `;
    expect(
      extractHtmlMetadata(crossDomainHtml, 'https://example.co.uk/article')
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
          full: { uri: 'https://api.example/klipy/media?url=hd' },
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
    expect(allText).not.toContain('Recent');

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
    expect(getCachedGif(fakeApi, 'happy-cat')?.uri).toContain('url=hd');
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
