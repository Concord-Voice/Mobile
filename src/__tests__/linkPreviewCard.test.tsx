import { Alert } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { ConcordApi } from '../core/ConcordApi';
import { fetchMobileLinkPreview } from '../services/linkPreviewService';
import { useSession } from '../state/session';
import { useLinkPreviewStore } from '../stores/linkPreviewStore';
import { useSecurityStore } from '../stores/securityStore';
import { LinkPreviewList } from '../ui/components/LinkPreviewList';
import {
  clearIdentityImageSourceCache,
  type IdentityImageSource,
  useIdentityImageSource,
} from '../ui/components/useIdentityImageSource';

jest.mock('../services/linkPreviewService', () => ({
  fetchMobileLinkPreview: jest.fn(),
}));

const fetchPreview = jest.mocked(fetchMobileLinkPreview);
const URL_TEXT = 'https://www.example.com/a';
const preview = {
  requestedUrl: URL_TEXT,
  finalUrl: URL_TEXT,
  finalDomain: 'www.example.com',
  title: 'A title',
  description: 'A description',
  siteName: 'Example',
  thumbnail: null,
};

let tree: ReactTestRenderer.ReactTestRenderer;

async function render(element: React.ReactElement) {
  await ReactTestRenderer.act(async () => tree?.unmount());
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(element);
  });
}

const list = () => <LinkPreviewList messageId="m1" text={`See ${URL_TEXT}`} />;
const shown = () => JSON.stringify(tree.toJSON());

async function press(label: string) {
  const [node] = tree.root.findAll(
    n =>
      n.props.accessibilityLabel === label &&
      typeof n.props.onPress === 'function',
  );
  await ReactTestRenderer.act(async () => node.props.onPress());
}

const initialSession = useSession.getState();

beforeEach(() => {
  fetchPreview.mockReset().mockResolvedValue({ ok: true, preview });
  useLinkPreviewStore.getState().reset();
  useSecurityStore.setState({ locked: false });
  useSession.setState(initialSession);
  clearIdentityImageSourceCache();
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => tree?.unmount());
  jest.restoreAllMocks();
});

describe('link preview cards', () => {
  it('asks first, then loads, opens only after a confirmation and hides', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await render(list());
    expect(shown()).toContain('site sees your IP');
    expect(fetchPreview).not.toHaveBeenCalled();

    await press('Preview link from www.example.com');
    expect(fetchPreview).toHaveBeenCalledWith(
      expect.objectContaining({ url: URL_TEXT, trigger: 'on-demand' }),
    );
    expect(shown()).toContain('A description');
    expect(shown()).toContain(' · Example');

    await press('A title');
    expect(alert).toHaveBeenCalledTimes(1);

    await press('Hide preview');
    expect(tree.toJSON()).toBeNull();
  });

  it('loads by itself once the site is trusted, and keeps the result', async () => {
    fetchPreview.mockResolvedValue({
      ok: true,
      preview: {
        ...preview,
        thumbnailDataUri: 'data:image/png;base64,AA==',
        mediaMeta: {
          provider: 'spotify',
          authorName: 'Artist',
          durationSeconds: 65,
        },
      },
    });
    await render(list());
    await press('Trust all links from example.com');
    expect(fetchPreview).toHaveBeenCalledWith(
      expect.objectContaining({ trigger: 'auto' }),
    );
    expect(shown()).toContain('Artist • 1:05');
    expect(shown()).toContain('Listen on Spotify');
    expect(shown()).toContain('data:image/png');

    await ReactTestRenderer.act(async () => tree.unmount());
    await render(list());
    expect(shown()).toContain('A title');
    expect(fetchPreview).toHaveBeenCalledTimes(1);
  });

  it('says so when the list of trusted sites is full', async () => {
    useLinkPreviewStore.setState({
      policy: {
        mode: 'allow_exceptions',
        allowDomains: Array.from({ length: 200 }, (_, i) => `s${i}.example.org`),
        denyDomains: [],
      },
    });
    await render(list());
    await press('Trust all links from example.com');
    expect(shown()).toContain('Trusted domain limit reached.');
  });

  it('offers a retry after a network error but not after a final answer', async () => {
    fetchPreview.mockRejectedValueOnce(new Error('offline'));
    await render(list());
    await press('Preview link from www.example.com');
    expect(shown()).toContain('Could not load this preview.');
    fetchPreview.mockResolvedValueOnce({ ok: false, reason: 'no_metadata' });
    await press('Retry preview for www.example.com');
    expect(shown()).toContain('No preview metadata available.');
    expect(shown()).not.toContain('Retry');
  });

  it('drops fetched content while the app is locked', async () => {
    await render(list());
    await press('Preview link from www.example.com');
    await ReactTestRenderer.act(async () =>
      useSecurityStore.setState({ locked: true }),
    );
    expect(shown() ?? '').not.toContain('A title');
  });

  it('shows nothing for a suppressed or unreadable message', async () => {
    await render(
      <LinkPreviewList messageId="m1" text={URL_TEXT} embedsSuppressed />,
    );
    expect(tree.toJSON()).toBeNull();
  });
});

describe('link preview store', () => {
  it('keeps a bounded number of previews and forgets them on lock', () => {
    const store = useLinkPreviewStore.getState();
    for (let i = 0; i < 65; i += 1) store.cachePreview(`u${i}`, preview);
    expect(store.getCachedPreview('u0')).toBeUndefined();
    expect(store.getCachedPreview('u64')).toBe(preview);
    const heavy = { ...preview, thumbnailDataUri: 'x'.repeat(13_000_000) };
    store.cachePreview('h1', heavy);
    store.cachePreview('h2', heavy);
    expect(store.getCachedPreview('h1')).toBeUndefined();
    expect(store.getCachedPreview('h2')).toBe(heavy);
    store.clearCache();
    expect(store.getCachedPreview('h2')).toBeUndefined();
  });

  it('changes the policy and restores the default at sign-out', () => {
    const store = useLinkPreviewStore.getState();
    store.setStripTrackingParams(false);
    expect(store.trustDomain('www.example.com')).toEqual({ ok: true });
    expect(store.trustDomain('127.0.0.1').ok).toBe(false);
    store.setMode('allow_all');
    store.removeAllowDomain('example.com');
    expect(useLinkPreviewStore.getState().policy).toMatchObject({
      mode: 'allow_all',
      allowDomains: [],
      stripTrackingParams: false,
    });
    store.reset();
    expect(useLinkPreviewStore.getState().policy.mode).toBe('deny_all');
  });
});

describe('useIdentityImageSource', () => {
  const ORIGIN = 'https://api.example.test';
  const PROTECTED = '/api/v1/media/avatars/me.png';
  let seen: IdentityImageSource | undefined;

  function Probe({ url }: { readonly url?: string | null }) {
    seen = useIdentityImageSource(url);
    return null;
  }

  function signIn() {
    const api = new ConcordApi(ORIGIN, 'machine', jest.fn());
    const load = jest.spyOn(api, 'identityMediaSource');
    jest.spyOn(api, 'isProtectedIdentityMediaUrl').mockImplementation(uri =>
      uri.startsWith(`${ORIGIN}/api/v1/media/`),
    );
    useSession.setState({ api });
    return load;
  }

  it('sends the session headers only to this server', async () => {
    const load = signIn().mockImplementation(async uri => ({
      uri,
      headers: { Authorization: 'Bearer test' }, // pragma: allowlist secret
    }));
    await render(<Probe url="https://cdn.example.org/a.png" />);
    expect(seen).toEqual({ uri: 'https://cdn.example.org/a.png' });
    expect(load).not.toHaveBeenCalled();

    await render(<Probe url={PROTECTED} />);
    expect(seen).toEqual({
      uri: ORIGIN + PROTECTED,
      headers: { Authorization: 'Bearer test' }, // pragma: allowlist secret
    });
    await render(<Probe url={PROTECTED} />);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('has no source without a safe address or when signing fails', async () => {
    signIn().mockRejectedValue(new Error('offline'));
    await render(<Probe url={PROTECTED} />);
    expect(seen).toBeUndefined();
    await render(<Probe url="http://example.org/a.png" />);
    expect(seen).toBeUndefined();
    await render(<Probe url={null} />);
    expect(seen).toBeUndefined();
  });
});
