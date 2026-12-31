import {
  fetchLinkPreviewHop,
  sampleImagePixels,
  type LinkPreviewHopResponse,
} from '../ConcordCrypto';
import {
  fetchMobileLinkPreview,
  type LinkPreviewHopFn,
} from '../services/linkPreviewService';
import { bytesToBase64 } from '../utils/base64url';
import {
  DEFAULT_LINK_PREVIEW_POLICY,
  type LinkPreviewPolicy,
} from '../utils/linkPreview';
import {
  decodeHtmlEntities,
  extractHtmlMetadata,
  sniffImageMagicBytes,
} from '../utils/linkPreviewHtml';
import {
  cleanInstagramMetadata,
  matchMediaProvider,
  parseItunesLookupPayload,
  parseOembedPayload,
} from '../utils/linkPreviewProviders';
import { utf8DecodeLossy, utf8Encode } from '../utils/utf8';

jest.mock('../ConcordCrypto', () => ({
  fetchLinkPreviewHop: jest.fn(),
  sampleImagePixels: jest.fn(),
}));

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);
const YT_ID = 'dQw4w9WgXcQ';

const b64 = (body: string | Uint8Array) =>
  bytesToBase64(typeof body === 'string' ? utf8Encode(body) : body);

function hop(
  body: string | Uint8Array,
  overrides: Partial<LinkPreviewHopResponse> = {},
): LinkPreviewHopResponse {
  return {
    status: 200,
    contentType: 'text/html; charset=utf-8',
    location: null,
    bodyBase64: b64(body),
    truncated: false,
    ...overrides,
  };
}

const redirectTo = (location: string | null) =>
  hop('', { status: 302, location });

/** Answers each URL from `pages`, and records the order of the requests. */
function site(pages: Record<string, LinkPreviewHopResponse>) {
  const requested: string[] = [];
  const hopFn: LinkPreviewHopFn = async url => {
    requested.push(url);
    const page = pages[url];
    if (!page) throw new Error(`Unexpected request: ${url}`);
    return page;
  };
  return { hopFn, requested };
}

const load = (
  url: string,
  hopFn: LinkPreviewHopFn,
  policy?: LinkPreviewPolicy,
) =>
  fetchMobileLinkPreview({
    url,
    trigger: policy ? 'auto' : 'on-demand',
    policy: policy ?? DEFAULT_LINK_PREVIEW_POLICY,
    hopFn,
  });

const match = (url: string) => matchMediaProvider(new URL(url));

beforeEach(() => {
  jest.mocked(fetchLinkPreviewHop).mockReset();
  jest
    .mocked(sampleImagePixels)
    .mockReset()
    .mockResolvedValue(new Uint8Array(4));
});

describe('matchMediaProvider', () => {
  it.each([
    [`https://www.youtube.com/watch?v=${YT_ID}`, 'YouTube', 'video', '16:9'],
    [`https://youtu.be/${YT_ID}?t=3`, 'YouTube', 'video', '16:9'],
    [`https://m.youtube.com/shorts/${YT_ID}`, 'YouTube', 'short', '9:16'],
    [`https://youtube.com/live/${YT_ID}`, 'YouTube', 'live', '16:9'],
    [`https://youtube.com/embed/${YT_ID}`, 'YouTube', 'video', '16:9'],
    [
      `https://music.youtube.com/watch?v=${YT_ID}`,
      'YouTube Music',
      'video',
      '16:9',
    ],
  ])('reads %s', (url, siteName, mediaType, aspectRatio) => {
    expect(match(url)).toEqual({
      provider: 'youtube',
      siteName,
      mediaType,
      aspectRatio,
      oembedUrl: `https://www.youtube.com/oembed?url=${encodeURIComponent(
        `https://www.youtube.com/watch?v=${YT_ID}`,
      )}&format=json`,
    });
  });

  it.each([
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/watch',
    'https://youtu.be/nope',
    'https://youtu.be/',
    `https://www.youtube.com/channel/${YT_ID}`,
    'https://www.youtube.com/shorts',
    'https://youtube.com.example.org/watch?v=dQw4w9WgXcQ',
    'https://open.spotify.com/user/abc',
    'https://music.apple.com/us/artist/name/1',
    'https://www.tiktok.com/',
    'https://www.instagram.com/someone/',
    'https://example.com/',
  ])('does not claim %s', url => {
    expect(match(url)).toBeNull();
  });

  it('builds a Spotify lookup without the locale and the share token', () => {
    expect(
      match('https://open.spotify.com/intl-de/track/abc123?si=secret'),
    ).toMatchObject({
      provider: 'spotify',
      mediaType: 'track',
      aspectRatio: '1:1',
      oembedUrl: `https://open.spotify.com/oembed?url=${encodeURIComponent(
        'https://open.spotify.com/track/abc123',
      )}`,
    });
  });

  it.each([
    ['album/x/111', 'album', '1:1', '111'],
    ['album/x/111?i=222', 'track', '1:1', '222'],
    ['album/x/111?i=bad', 'album', '1:1', '111'],
    ['song/x/333', 'track', '1:1', '333'],
    ['playlist/x/444', 'playlist', '1:1', '444'],
    ['music-video/x/555', 'video', '16:9', '555'],
  ])('reads Apple Music %s', (path, mediaType, aspectRatio, id) => {
    expect(match(`https://music.apple.com/GB/${path}`)).toEqual({
      provider: 'apple_music',
      siteName: 'Apple Music',
      mediaType,
      aspectRatio,
      itunesLookupUrl: `https://itunes.apple.com/lookup?id=${id}&country=gb`,
      itunesTargetId: id,
    });
  });

  it('looks up only full TikTok video links, not short links', () => {
    expect(
      match('https://www.tiktok.com/@a/video/123?tracking=1')?.oembedUrl,
    ).toBe(
      `https://www.tiktok.com/oembed?url=${encodeURIComponent(
        'https://www.tiktok.com/@a/video/123',
      )}`,
    );
    const short = match('https://vm.tiktok.com/ZMabc/');
    expect(short).toMatchObject({ provider: 'tiktok', mediaType: 'short' });
    expect(short?.oembedUrl).toBeUndefined();
  });

  it.each([
    ['p', 'post', '1:1'],
    ['reel', 'reel', '9:16'],
    ['reels', 'reel', '9:16'],
    ['tv', 'reel', '9:16'],
  ])('reads Instagram /%s/', (kind, mediaType, aspectRatio) => {
    expect(match(`https://www.instagram.com/${kind}/Abc_1/`)).toMatchObject({
      provider: 'instagram',
      mediaType,
      aspectRatio,
    });
  });
});

describe('provider payloads', () => {
  it('cleans an oEmbed answer and refuses an unsafe thumbnail', () => {
    expect(
      parseOembedPayload(
        {
          title: `  A \n title ${'x'.repeat(300)}`,
          author_name: 'Someone',
          thumbnail_url: 'https://i.example.com/a.jpg#frag',
        },
        'Fallback',
      ),
    ).toEqual({
      title: `A title ${'x'.repeat(191)}…`,
      authorName: 'Someone',
      collectionName: null,
      siteName: 'Fallback',
      durationSeconds: null,
      thumbnailUrl: 'https://i.example.com/a.jpg',
    });
    for (const thumbnail_url of [
      'http://i.example.com/a.jpg',
      'https://user:pw@i.example.com/a.jpg', // pragma: allowlist secret trufflehog:ignore
      'https://i.example.com:8443/a.jpg',
      'not a url',
      `https://i.example.com/${'a'.repeat(3000)}`,
      7,
    ]) {
      expect(
        parseOembedPayload({ title: 'T', thumbnail_url }, 'F')?.thumbnailUrl,
      ).toBeNull();
    }
  });

  it.each([null, [], 'text', {}, { title: '   ' }])(
    'has nothing to show for the oEmbed answer %j',
    raw => {
      expect(parseOembedPayload(raw, 'F')).toBeNull();
    },
  );

  it('picks the linked track and asks for larger artwork', () => {
    const results = [
      { trackId: 1, trackName: 'Other' },
      {
        trackId: 2,
        trackName: 'Song',
        artistName: 'Artist',
        collectionName: 'Album',
        artworkUrl100: 'https://is1-ssl.mzstatic.com/image/a/100x100bb.jpg',
        trackTimeMillis: 61_400,
      },
    ];
    expect(parseItunesLookupPayload({ results }, '2')).toEqual({
      title: 'Song',
      authorName: 'Artist',
      collectionName: 'Album',
      siteName: 'Apple Music',
      durationSeconds: 61,
      thumbnailUrl: 'https://is1-ssl.mzstatic.com/image/a/600x600bb.jpg',
    });
    expect(parseItunesLookupPayload({ results }, '9')?.title).toBe('Other');
  });

  it('does not repeat an album name and leaves other artwork hosts alone', () => {
    expect(
      parseItunesLookupPayload({
        results: [
          {
            collectionName: 'Album',
            artworkUrl60: 'https://cdn.example.com/60x60bb.jpg',
          },
        ],
      }),
    ).toMatchObject({
      title: 'Album',
      collectionName: null,
      durationSeconds: null,
      thumbnailUrl: 'https://cdn.example.com/60x60bb.jpg',
    });
  });

  it.each([null, [], {}, { results: [] }, { results: [null] }, { results: [{}] }])(
    'has nothing to show for the iTunes answer %j',
    raw => {
      expect(parseItunesLookupPayload(raw, '1')).toBeNull();
    },
  );

  it('splits an Instagram title and hides the login wall', () => {
    const meta = {
      title: null,
      description: null,
      siteName: null,
      imageUrl: null,
      durationSeconds: null,
      mobileUrl: null,
    };
    expect(
      cleanInstagramMetadata(
        { ...meta, title: 'Al (@al.b) on Instagram: “Hello there”' },
        'post',
      ),
    ).toEqual({
      title: 'Hello there',
      description: null,
      authorName: '@al.b',
    });
    expect(
      cleanInstagramMetadata(
        { ...meta, title: 'Al (@al) on Instagram: ""' },
        'reel',
      ).title,
    ).toBe('Instagram Reel');
    expect(
      cleanInstagramMetadata({ ...meta, title: 'Login • Instagram' }, 'reel')
        .title,
    ).toBe('Instagram Reel');
    expect(
      cleanInstagramMetadata({ ...meta, title: 'Instagram' }, 'post').title,
    ).toBe('Instagram Post');
    expect(
      cleanInstagramMetadata({ ...meta, title: 'A page' }, 'post'),
    ).toEqual({ title: 'A page', description: null, authorName: null });
  });
});

describe('extractHtmlMetadata', () => {
  const read = (html: string, base = 'https://www.example.com/a/b') =>
    extractHtmlMetadata(html, base);

  it('prefers Open Graph tags and resolves addresses against the page', () => {
    expect(
      read(`<!DOCTYPE html><?xml?><html><head>
        <!-- <meta property="og:title" content="Commented out"> -->
        <script>var a = '<meta property="og:title" content="Script">';</script>
        <style>a > b {}</style>
        <title>Doc title</title><title>Second</title>
        <meta name="twitter:title" content="Twitter title">
        <meta property="og:title" content='Fish &amp; &quot;Chips&quot;'>
        <meta property="og:title" content="Later duplicate">
        <meta property=og:site_name content=Example>
        <meta name="description" content="Meta description">
        <meta property="og:image" content="/img.png#x">
        <meta property="music:duration" content="125">
        <meta charset>
        <meta property="og:unknown" content="x">
        <link rel="stylesheet" href="/s.css">
        <link rel="alternate" href="/feed">
        <link rel="alternate" media="only screen and (max-width: 640px)" href="https://m.example.com/a">
        <link rel="alternate" media="handheld" href="https://m.example.com/b">
        </head><body><meta property="og:description" content="In body"></body>`),
    ).toEqual({
      title: 'Fish & "Chips"',
      description: 'Meta description',
      siteName: 'Example',
      imageUrl: 'https://www.example.com/img.png',
      durationSeconds: 125,
      mobileUrl: 'https://m.example.com/a',
    });
  });

  it.each([
    'https://m.example.org/a',
    'https://user:pw@m.example.com/a', // pragma: allowlist secret trufflehog:ignore
    'https://m.example.com:8443/a',
    'http://m.example.com/a',
  ])('refuses %s as the mobile address', href => {
    expect(
      read(`<link rel="alternate" media="handheld" href="${href}">`).mobileUrl,
    ).toBeNull();
  });

  it.each([
    ['', null],
    ['no tags', null],
    ['<title>Unclosed', ''],
    ['<title>T</title', 'T'],
    ['<!-- never closed <title>T</title>', null],
    ['<script>never closed <title>T</title>', null],
    ['<meta property="og:title content="x"', null],
    ['< ><title>T</title>', 'T'],
  ])('survives broken HTML %j', (html, title) => {
    expect(read(html).title).toBe(title || null);
  });

  it('ignores a duration or an image that makes no sense', () => {
    for (const value of ['0', '-5', 'abc', '90000']) {
      expect(
        read(`<meta property="video:duration" content="${value}">`)
          .durationSeconds,
      ).toBeNull();
    }
    for (const value of [
      ' ',
      'http://example.com/a.png',
      'https://[bad',
      `/${'a'.repeat(3000)}`,
    ]) {
      expect(
        read(`<meta property="og:image" content="${value}">`).imageUrl,
      ).toBeNull();
    }
  });

  it('shortens a long title', () => {
    const title = read(`<title>${'x'.repeat(500)}</title>`).title;
    expect(title).toHaveLength(200);
    expect(title?.endsWith('…')).toBe(true);
  });

  it('decodes entities and keeps what it does not know', () => {
    expect(decodeHtmlEntities('a&#65;&#x42;&#X43;&nbsp;&lt;')).toBe('aABC <');
    expect(decodeHtmlEntities('&bogus; &#0; &#xD800; &#zz; & &')).toBe(
      '&bogus; &#0; &#xD800; &#zz; & &',
    );
  });

  it('tells image types from their first bytes', () => {
    const bytes = (...head: number[]) =>
      new Uint8Array([...head, ...new Array(12).fill(0)]);
    const webp = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
    expect(sniffImageMagicBytes(PNG)).toBe('image/png');
    expect(sniffImageMagicBytes(bytes(0xff, 0xd8, 0xff))).toBe('image/jpeg');
    expect(
      sniffImageMagicBytes(bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61)),
    ).toBe('image/gif');
    expect(sniffImageMagicBytes(bytes(...webp))).toBe('image/webp');
    expect(sniffImageMagicBytes(bytes(0x3c, 0x73, 0x76, 0x67))).toBeNull();
    expect(sniffImageMagicBytes(PNG.slice(0, 8))).toBeNull();
  });

  it('replaces bad UTF-8 instead of failing', () => {
    expect(utf8DecodeLossy(utf8Encode('aé€😀'))).toBe('aé€😀');
    // A stray continuation byte, an overlong form, a surrogate and a cut sequence.
    expect(
      utf8DecodeLossy(
        new Uint8Array([0x80, 0x61, 0xc0, 0x80, 0xed, 0xa0, 0x80, 0xe2, 0x82]),
      ),
    ).toBe('\ufffda' + '\ufffd'.repeat(7));
  });
});

describe('fetchMobileLinkPreview', () => {
  const page = '<title>Page</title><meta property="og:image" content="/i.png">';

  it('loads a page with its thumbnail and drops tracking parameters', async () => {
    const { hopFn, requested } = site({
      'https://example.com/a?x=1%7C2': hop(page),
      'https://example.com/i.png': hop(PNG),
    });
    const result = await load(
      'https://example.com/a?x=1|2&utm_source=mail#top',
      hopFn,
    );
    expect(requested).toEqual([
      'https://example.com/a?x=1%7C2',
      'https://example.com/i.png',
    ]);
    expect(result).toMatchObject({
      ok: true,
      preview: {
        finalDomain: 'example.com',
        title: 'Page',
        siteName: 'example.com',
        kind: 'link',
        thumbnailDataUri: `data:image/png;base64,${b64(PNG)}`,
      },
    });
  });

  it.each([
    ['a bitmap that the phone refuses', hop(PNG), null],
    ['something that is not an image', hop('<svg xmlns="x"></svg>'), PNG],
    ['a cut image', hop(PNG, { truncated: true }), PNG],
    ['a missing image', hop(PNG, { status: 404 }), PNG],
  ])('shows the page without %s', async (_name, image, pixels) => {
    jest.mocked(sampleImagePixels).mockResolvedValue(pixels);
    const { hopFn } = site({
      'https://example.com/a': hop(page),
      'https://example.com/i.png': image,
    });
    expect(await load('https://example.com/a', hopFn)).toMatchObject({
      ok: true,
      preview: { title: 'Page', thumbnailDataUri: null },
    });
  });

  it.each([
    'http://example.com/',
    'https://127.0.0.1/',
    'https://example.com:8443/',
    'https://user:pw@example.com/', // pragma: allowlist secret trufflehog:ignore
    'nonsense',
    '',
  ])('refuses %j before any request', async url => {
    const { hopFn, requested } = site({});
    expect(await load(url, hopFn)).toEqual({
      ok: false,
      reason: 'invalid_url',
    });
    expect(requested).toEqual([]);
  });

  it.each([
    [redirectTo('https://127.0.0.1/'), 'blocked_address'],
    [redirectTo('http://example.com/plain'), 'blocked_address'],
    [redirectTo('https://[bad'), 'invalid_url'],
    [redirectTo(null), 'too_many_redirects'],
    [redirectTo('/a'), 'too_many_redirects'],
    [hop(page, { status: 500 }), 'network_error'],
    [hop('{}', { contentType: 'application/json' }), 'unsupported_content'],
    [hop('<p>Nothing</p>'), 'no_metadata'],
  ])('reports why a page has no preview (%#)', async (answer, reason) => {
    const { hopFn } = site({ 'https://example.com/a': answer });
    expect(await load('https://example.com/a', hopFn)).toEqual({
      ok: false,
      reason,
    });
  });

  it('checks the policy again on every redirect of an automatic preview', async () => {
    const policy: LinkPreviewPolicy = {
      mode: 'allow_exceptions',
      allowDomains: ['example.com'],
      denyDomains: [],
    };
    const { hopFn, requested } = site({
      'https://example.com/a': redirectTo('https://tracker.example.org/'),
      'https://example.com/b': hop(
        '<title>B</title><meta property="og:image" content="https://tracker.example.org/i.png">',
      ),
    });
    expect(await load('https://example.com/a', hopFn, policy)).toEqual({
      ok: false,
      reason: 'policy_denied',
    });
    expect(await load('https://example.org/', hopFn, policy)).toEqual({
      ok: false,
      reason: 'policy_denied',
    });
    expect(await load('https://example.com/b', hopFn, policy)).toMatchObject({
      ok: true,
      preview: { thumbnailDataUri: null },
    });
    expect(requested).toEqual(['https://example.com/a', 'https://example.com/b']);
  });

  it('uses the provider lookup, and the page itself when that fails', async () => {
    const url = 'https://open.spotify.com/track/abc';
    const lookup = match(url)?.oembedUrl ?? '';
    const answer = { title: 'Song', thumbnail_url: 'https://i.example.com/a' };
    expect(
      await load(
        url,
        site({
          [lookup]: hop(JSON.stringify(answer)),
          'https://i.example.com/a': hop(PNG),
        }).hopFn,
      ),
    ).toMatchObject({
      ok: true,
      preview: {
        title: 'Song',
        kind: 'rich_media',
        thumbnailDataUri: expect.stringMatching(/^data:image\/png/),
        mediaMeta: { provider: 'spotify', mediaType: 'track' },
      },
    });
    for (const broken of [
      hop('not json'),
      hop('{}'),
      hop('{}', { status: 404 }),
    ]) {
      expect(
        await load(url, site({ [lookup]: broken, [url]: hop(page) }).hopFn),
      ).toMatchObject({
        ok: true,
        preview: {
          title: 'Page',
          siteName: 'Spotify',
          mediaMeta: { provider: 'spotify' },
        },
      });
    }
  });

  it('reads Apple Music and Instagram links', async () => {
    const apple = 'https://music.apple.com/us/song/x/2';
    expect(
      await load(
        apple,
        site({
          'https://itunes.apple.com/lookup?id=2&country=us': hop(
            JSON.stringify({ results: [{ trackId: 2, trackName: 'Song' }] }),
          ),
        }).hopFn,
      ),
    ).toMatchObject({ ok: true, preview: { title: 'Song' } });
    const insta = 'https://www.instagram.com/p/Abc/';
    expect(
      await load(
        insta,
        site({
          [insta]: hop('<title>Al (@al) on Instagram: "Hi"</title>'),
        }).hopFn,
      ),
    ).toMatchObject({
      ok: true,
      preview: { title: 'Hi', mediaMeta: { authorName: '@al' } },
    });
  });

  it.each([
    ['E_CONCORD_PREVIEW_INVALID_URL', 'invalid_url'],
    ['E_CONCORD_PREVIEW_UNSUPPORTED_SCHEME', 'unsupported_scheme'],
    ['E_CONCORD_PREVIEW_BLOCKED_ADDRESS', 'blocked_address'],
    ['E_CONCORD_PREVIEW_TIMEOUT', 'timeout'],
    ['E_OTHER', 'network_error'],
  ])('maps the native error %s', async (code, reason) => {
    jest
      .mocked(fetchLinkPreviewHop)
      .mockRejectedValue(Object.assign(new Error('x'), { code }));
    expect(
      await fetchMobileLinkPreview({
        url: 'https://example.com/',
        trigger: 'on-demand',
        policy: DEFAULT_LINK_PREVIEW_POLICY,
      }),
    ).toEqual({ ok: false, reason });
  });

  it('shares one request for the same link and runs two at a time', async () => {
    const release: Array<() => void> = [];
    jest.mocked(fetchLinkPreviewHop).mockImplementation(
      () =>
        new Promise(resolve => {
          release.push(() => resolve(hop('<title>T</title>')));
        }),
    );
    const start = (path: string) =>
      fetchMobileLinkPreview({
        url: `https://example.com/${path}`,
        trigger: 'on-demand',
        policy: DEFAULT_LINK_PREVIEW_POLICY,
      });
    const settle = () => new Promise<void>(resolve => setImmediate(resolve));
    const all = [start('1'), start('1'), start('2'), start('3')];
    await settle();
    expect(fetchLinkPreviewHop).toHaveBeenCalledTimes(2);
    release[0]();
    await settle();
    expect(fetchLinkPreviewHop).toHaveBeenCalledTimes(3);
    release.slice(1).forEach(done => done());
    expect((await Promise.all(all)).every(r => r.ok)).toBe(true);
  });
});
