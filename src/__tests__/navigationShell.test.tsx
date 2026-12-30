import type { ReactElement } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Image,
} from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ReactTestRenderer from 'react-test-renderer';
import type { ConcordApi } from '../core/ConcordApi';
import { useSession } from '../state/session';
import { useChannelStore } from '../stores/channelStore';
import { useMemberStore } from '../stores/memberStore';
import { usePermissionStore } from '../stores/permissionStore';
import { useProfileStore } from '../stores/profileStore';
import { resetAllStores } from '../stores/resetAll';
import { useServerStore } from '../stores/serverStore';
import { useUIStore } from '../stores/uiStore';
import { useUnreadStore } from '../stores/unreadStore';
import type { ServerWithRole } from '../types/server';
import { READ_MESSAGE_HISTORY, VIEW_TEXT_CHANNELS } from '../utils/permissions';
import { AlertsTab } from '../ui/AlertsTab';
import {
  RecoveryReset,
  RecoveryVerify,
  RegisterVerify,
} from '../ui/AuthScreens';
import { Avatar } from '../ui/components/Avatar';
import { BrandMark, ConcordWordmark } from '../ui/components/BrandMark';
import { ConnectionBanner } from '../ui/components/ConnectionBanner';
import { EmptyState } from '../ui/components/EmptyState';
import { SkeletonList } from '../ui/components/SkeletonList';
import { Home } from '../ui/Home';
import { ServerDrawer } from '../ui/ServerDrawer';
import { ServersTab } from '../ui/ServersTab';
import {
  CVNET_SERVER_URL,
  MfaCode,
  normalizeSelfHostedServerUrl,
  SignIn,
} from '../ui/SignIn';

const TS = '2026-12-25T10:00:00Z';
const initialSessionState = useSession.getState();

let mounted: ReactTestRenderer.ReactTestRenderer | null = null;
let reduceMotionSpy: jest.SpyInstance;

async function renderNode(element: ReactElement) {
  await ReactTestRenderer.act(async () => {
    mounted = ReactTestRenderer.create(element);
    await Promise.resolve();
  });
  return mounted as unknown as ReactTestRenderer.ReactTestRenderer;
}

function allText(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType('Text' as never)
    .map(t => {
      const children = t.props.children;
      return Array.isArray(children) ? children.join('') : String(children ?? '');
    })
    .join('|');
}

function findButtonByText(
  tree: ReactTestRenderer.ReactTestRenderer,
  label: string,
): ReactTestRenderer.ReactTestInstance | undefined {
  return tree.root.findAll(
    n =>
      (n.props.accessibilityRole === 'button' ||
        n.props.accessibilityRole === 'tab') &&
      typeof n.props.onPress === 'function' &&
      n
        .findAllByType('Text' as never)
        .some(t => {
          const children = t.props.children;
          const text = Array.isArray(children)
            ? children.join('')
            : String(children ?? '');
          return text === label;
        }),
  )[0];
}

async function pressButtonByText(
  tree: ReactTestRenderer.ReactTestRenderer,
  label: string,
) {
  const btn = findButtonByText(tree, label);
  expect(btn).toBeDefined();
  await ReactTestRenderer.act(async () => {
    await btn?.props.onPress();
    await Promise.resolve();
  });
}

async function pressByA11yLabel(
  tree: ReactTestRenderer.ReactTestRenderer,
  label: string,
) {
  const node = tree.root.findAll(
    n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];
  expect(node).toBeDefined();
  await ReactTestRenderer.act(async () => {
    await node?.props.onPress();
    await Promise.resolve();
  });
}

beforeEach(() => {
  reduceMotionSpy = jest
    .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
    .mockResolvedValue(true);
});

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    mounted?.unmount();
  });
  mounted = null;
  jest.useRealTimers();
  reduceMotionSpy.mockRestore();
  jest.restoreAllMocks();
  resetAllStores();
  useUIStore.getState().reset();
  useProfileStore.getState().reset();
  useSession.setState({
    ...initialSessionState,
    stage: { kind: 'signed_out' },
    busy: false,
    error: null,
    notice: null,
    api: null,
    identity: null,
    canResume: false,
  });
});

describe('UI primitive components', () => {
  it('renders BrandMark and ConcordWordmark as real images with accessibility labels', async () => {
    const symbolTree = await renderNode(<BrandMark size={48} />);
    const symbol = symbolTree.root.findByProps({
      accessibilityLabel: 'Concord Voice',
    });
    expect(symbol.props.accessibilityRole).toBe('image');
    expect(symbol.props.resizeMode).toBe('contain');
    expect(symbol.props.style).toEqual({ width: 48, height: 48 });

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const wordmarkTree = await renderNode(<ConcordWordmark width={240} />);
    const wordmark = wordmarkTree.root.findByProps({
      accessibilityLabel: 'Concord Voice',
    });
    expect(wordmark.props.accessibilityRole).toBe('image');
    expect(wordmark.props.resizeMode).toBe('contain');
    expect(wordmark.props.style).toEqual({ width: 240, height: 66 });
  });

  it('renders Avatar initial fallback, sanitized https image, and presence dot', async () => {
    const fallbackTree = await renderNode(
      <Avatar name="alice" status="online" colorScheme="leviathan" />,
    );
    expect(allText(fallbackTree)).toContain('A');
    expect(
      fallbackTree.root.findByProps({ accessibilityLabel: 'Status online' }),
    ).toBeDefined();

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const imageTree = await renderNode(
      <Avatar
        name="Bob"
        imageUrl="https://cdn.example.test/bob.png"
        status="dnd"
      />,
    );
    const img = imageTree.root.findByType(Image);
    expect(img.props.source).toEqual({ uri: 'https://cdn.example.test/bob.png' });
    expect(
      imageTree.root.findByProps({ accessibilityLabel: 'Status dnd' }),
    ).toBeDefined();

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const unsafeTree = await renderNode(
      <Avatar name="   " imageUrl={'java' + 'script:alert(1)'} />,
    );
    expect(unsafeTree.root.findAllByType(Image)).toHaveLength(0);
    expect(allText(unsafeTree)).toContain('?');
  });

  it('renders ConnectionBanner states and invokes Retry on offline', async () => {
    const onRetry = jest.fn();
    const connected = await renderNode(<ConnectionBanner state="connected" />);
    expect(connected.toJSON()).toBeNull();

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const offline = await renderNode(
      <ConnectionBanner state="offline" onRetry={onRetry} />,
    );
    expect(allText(offline)).toContain('Offline — check your connection');
    await pressByA11yLabel(offline, 'Retry connection');
    expect(onRetry).toHaveBeenCalledTimes(1);

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const reconnecting = await renderNode(
      <ConnectionBanner state="reconnecting" />,
    );
    expect(allText(reconnecting)).toContain('Reconnecting…');
    expect(reconnecting.root.findAllByType(ActivityIndicator)).toHaveLength(1);

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const justConnected = await renderNode(
      <ConnectionBanner state="just_connected" />,
    );
    expect(allText(justConnected)).toContain('Connected');
  });

  it('renders SkeletonList and pulses only when reduce motion is disabled', async () => {
    const staticTree = await renderNode(<SkeletonList rows={3} />);
    const progress = staticTree.root.find(
      n => n.type === ('View' as never) && n.props.accessibilityRole === 'progressbar',
    );
    expect(progress.props.accessibilityLabel).toBe('Loading');
    expect(progress.children).toHaveLength(3);

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    jest.useFakeTimers();
    reduceMotionSpy.mockResolvedValueOnce(false);
    await renderNode(<SkeletonList rows={2} />);
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(700);
    });
    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;
    jest.useRealTimers();
  });

  it('renders EmptyState with and without optional action button', async () => {
    const onAction = jest.fn();
    const withAction = await renderNode(
      <EmptyState
        title="Nothing here"
        body="Create something new."
        actionLabel="Create"
        onAction={onAction}
      />,
    );
    expect(allText(withAction)).toContain('Nothing here');
    expect(allText(withAction)).toContain('Create something new.');
    await pressButtonByText(withAction, 'Create');
    expect(onAction).toHaveBeenCalledTimes(1);

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const withoutAction = await renderNode(
      <EmptyState title="Empty" body="All clear." />,
    );
    expect(
      withoutAction.root.findAllByProps({ accessibilityRole: 'button' }),
    ).toHaveLength(0);
  });
});

describe('SignIn and AuthScreens flows', () => {
  it('normalizes self-hosted server addresses safely', () => {
    expect(normalizeSelfHostedServerUrl('chat.example.test/')).toBe(
      'https://chat.example.test',
    );
    expect(normalizeSelfHostedServerUrl('localhost:8080')).toBe(
      'http://localhost:8080',
    );
    expect(() => normalizeSelfHostedServerUrl('http://insecure.example')).toThrow(
      'Plain http is only allowed for the local dev stack',
    );
    expect(() => normalizeSelfHostedServerUrl('   ')).toThrow(
      'Please enter a server domain or IP address.',
    );
  });

  it('mirrors Desktop connection selector and routes CVNet and self-hosted flows', async () => {
    const signIn = jest.fn(async () => {});
    const beginRegister = jest.fn(async () => {});
    const beginRecovery = jest.fn(async () => {});
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        auth: {
          termsUrl: 'https://chat.example.test/terms',
          privacyPolicyUrl: 'https://chat.example.test/privacy',
        },
      }),
    } as Response);
    useSession.setState({ signIn, beginRegister, beginRecovery });

    const tree = await renderNode(
      <SafeAreaProvider>
        <SignIn />
      </SafeAreaProvider>,
    );
    expect(allText(tree)).toContain('Choose how you connect');
    expect(allText(tree)).toContain('Sign In to Existing Account');
    expect(allText(tree)).toContain('Create New Account');
    expect(allText(tree)).toContain('Connect to Self-Hosted Server');
    expect(allText(tree)).not.toContain('Welcome Back');

    // Select Sign In to Existing Account -> CVNet login (no Server field, no Welcome Back)
    await pressByA11yLabel(tree, 'Sign In to Existing Account');
    await pressButtonByText(tree, 'Continue');
    expect(allText(tree)).toContain('Sign in to your Concord Voice account');
    expect(allText(tree)).not.toContain('Welcome Back');
    expect(
      tree.root.findAll(n => n.props.accessibilityLabel === 'Server'),
    ).toHaveLength(0);
    expect(
      tree.root.findAll(n => n.props.accessibilityLabel === 'Server address'),
    ).toHaveLength(0);

    await ReactTestRenderer.act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Email' })
        .props.onChangeText('alice@example.test');
      tree.root
        .findByProps({ accessibilityLabel: 'Password' })
        .props.onChangeText('password123');
    });
    await pressButtonByText(tree, 'Sign In');
    expect(signIn).toHaveBeenCalledWith(
      CVNET_SERVER_URL,
      'alice@example.test',
      'password123',
    );

    // SSO unavailable notice on Login
    await pressByA11yLabel(tree, 'Continue with Google');
    expect(allText(tree)).toContain(
      'Google sign-in is not yet configured for this build. Use email and password.',
    );

    // Back to Connection Options -> Create New Account (CVNet, no Server field)
    await pressButtonByText(tree, '← Back to Connection Options');
    await pressByA11yLabel(tree, 'Create New Account');
    await pressButtonByText(tree, 'Continue');
    expect(allText(tree)).toContain('Create Your Account');
    expect(
      tree.root.findAll(n => n.props.accessibilityLabel === 'Server'),
    ).toHaveLength(0);
    await pressByA11yLabel(tree, 'Continue with Apple');
    expect(allText(tree)).toContain(
      'Apple sign-in is not yet configured for this build. Use email registration.',
    );
    await ReactTestRenderer.act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Email' })
        .props.onChangeText('alice@example.test');
      tree.root
        .findByProps({ accessibilityLabel: 'Username' })
        .props.onChangeText('alice');
      tree.root
        .findByProps({ accessibilityLabel: 'Password' })
        .props.onChangeText('Ab1!abcdefgh');
    });
    await ReactTestRenderer.act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const age = tree.root.findByProps({
      accessibilityLabel: 'I am at least 16 years old',
    });
    const terms = tree.root.findByProps({
      accessibilityLabel: 'Accept Terms of Service',
    });
    const privacy = tree.root.findByProps({
      accessibilityLabel: 'Accept Privacy Policy',
    });
    expect(age.props.accessibilityRole).toBe('checkbox');
    expect(terms.props.accessibilityState).toMatchObject({ checked: false });
    expect(privacy.props.accessibilityState).toMatchObject({ checked: false });
    expect(
      tree.root.findByProps({ accessibilityLabel: 'View Terms of Service' }),
    ).toBeDefined();
    expect(
      tree.root.findByProps({ accessibilityLabel: 'View Privacy Policy' }),
    ).toBeDefined();
    await pressByA11yLabel(tree, 'I am at least 16 years old');
    await pressByA11yLabel(tree, 'Accept Terms of Service');
    await pressByA11yLabel(tree, 'Accept Privacy Policy');
    await pressButtonByText(tree, 'Create Account');
    expect(beginRegister).toHaveBeenCalledWith(
      CVNET_SERVER_URL,
      'alice@example.test',
      'alice',
      'Ab1!abcdefgh',
      { ageConfirmed: true, termsAccepted: true, privacyAccepted: true },
      undefined,
    );
    expect(
      tree.root.findAll(n => n.props.accessibilityLabel === 'Invite code'),
    ).toHaveLength(0);

    // Back to Connection Options -> Connect to Self-Hosted Server
    await pressButtonByText(tree, '← Back to Connection Options');
    await pressByA11yLabel(tree, 'Connect to Self-Hosted Server');
    await pressButtonByText(tree, 'Continue');
    expect(allText(tree)).toContain('Connect to Self-Hosted Server');

    // Invalid non-loopback http URL rejected inline
    await ReactTestRenderer.act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Server address' })
        .props.onChangeText('http://insecure.example');
    });
    await pressButtonByText(tree, 'Connect to Server');
    expect(allText(tree)).toContain(
      'Plain http is only allowed for the local dev stack',
    );

    // Bare domain normalized to https:// and used across Login & Forgot
    await ReactTestRenderer.act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Server address' })
        .props.onChangeText('chat.example.test');
    });
    await pressButtonByText(tree, 'Connect to Server');
    expect(allText(tree)).toContain('Sign in to chat.example.test');

    await pressButtonByText(tree, 'Forgot password?');
    expect(allText(tree)).toContain('Server: chat.example.test');
    await ReactTestRenderer.act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Email' })
        .props.onChangeText('alice@example.test');
    });
    await pressButtonByText(tree, 'Send recovery email');
    expect(beginRecovery).toHaveBeenCalledWith(
      'https://chat.example.test',
      'alice@example.test',
    );

    await pressByA11yLabel(tree, 'Back');
    await ReactTestRenderer.act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Email' })
        .props.onChangeText('alice@example.test');
      tree.root
        .findByProps({ accessibilityLabel: 'Password' })
        .props.onChangeText('password123');
    });
    await pressButtonByText(tree, 'Sign In');
    expect(signIn).toHaveBeenLastCalledWith(
      'https://chat.example.test',
      'alice@example.test',
      'password123',
    );

    // Back to Connection Options resets custom server and clears credentials
    await pressButtonByText(tree, '← Back to Connection Options');
    await pressByA11yLabel(tree, 'Sign In to Existing Account');
    await pressButtonByText(tree, 'Continue');
    expect(allText(tree)).toContain('Sign in to your Concord Voice account');
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Email' }).props.value,
    ).toBe('');
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Password' }).props.value,
    ).toBe('');
  });

  // The `false`, rejected and HTTP 500 rows are negative controls.
  it.each([
    [
      'shows the MFA notice when signup requires MFA',
      async () => ({
        ok: true,
        json: async () => ({ auth: { mfaRequiredAtSignup: true } }),
      }),
      true,
    ],
    [
      'control: hides the MFA notice when signup does not require MFA',
      async () => ({
        ok: true,
        json: async () => ({ auth: { mfaRequiredAtSignup: false } }),
      }),
      false,
    ],
    [
      'control: hides the MFA notice when the capabilities fetch rejects',
      async () => {
        throw new Error('network down');
      },
      false,
    ],
    [
      'control: hides the MFA notice when the capabilities fetch is an HTTP 500',
      async () => ({
        ok: false,
        json: async () => ({ auth: { mfaRequiredAtSignup: true } }),
      }),
      false,
    ],
  ])('create-account form %s', async (_name, respond, shown) => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(respond as unknown as typeof fetch);

    const tree = await renderNode(
      <SafeAreaProvider>
        <SignIn />
      </SafeAreaProvider>,
    );
    await pressByA11yLabel(tree, 'Create New Account');
    await pressButtonByText(tree, 'Continue');
    await ReactTestRenderer.act(
      () => new Promise<void>(resolve => setTimeout(resolve, 0)),
    );

    // The form rendered and the fetch settled (consent links become enabled).
    expect(allText(tree)).toContain('Create Your Account');
    expect(fetchSpy).toHaveBeenCalledWith(
      `${CVNET_SERVER_URL}/api/v1/server/capabilities`,
      expect.anything(),
    );
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Accept Terms of Service' })
        .props.accessibilityState,
    ).toMatchObject({ disabled: false });

    const text = allText(tree);
    expect({
      mfaNoticeShown: text.includes(
        'This server requires two-step verification. After creating your account, you will need the Concord Voice desktop app to set up an authenticator app before you can use your account here.',
      ),
      mentionsTwoStep: text.includes('two-step verification'),
    }).toEqual({ mfaNoticeShown: shown, mentionsTwoStep: shown });
  });

  describe('invite code on self-hosted sign-up', () => {
    const HOST_A = 'https://chat.example.test';
    const required = {
      ok: true,
      status: 200,
      json: async () => ({ auth: { serviceInviteRequired: true } }),
    };

    /** Opens the register form on server A with everything but the invite filled in. */
    async function openForm(answer: (url: string) => Promise<unknown>) {
      const beginRegister = jest.fn(async () => {});
      jest
        .spyOn(globalThis, 'fetch')
        .mockImplementation((async (url: string) => answer(url)) as never);
      useSession.setState({ beginRegister, error: null });
      const tree = await renderNode(
        <SafeAreaProvider>
          <SignIn />
        </SafeAreaProvider>,
      );
      const fill = (label: string, value: string) =>
        ReactTestRenderer.act(async () => {
          tree.root
            .findByProps({ accessibilityLabel: label })
            .props.onChangeText(value);
        });
      const fillAccount = async () => {
        await fill('Email', 'alice@example.test');
        await fill('Username', 'alice');
        await fill('Password', 'Ab1!abcdefgh');
        await pressByA11yLabel(tree, 'I am at least 16 years old');
        await pressByA11yLabel(tree, 'Accept Terms of Service');
        await pressByA11yLabel(tree, 'Accept Privacy Policy');
      };
      await pressByA11yLabel(tree, 'Connect to Self-Hosted Server');
      await pressButtonByText(tree, 'Continue');
      await fill('Server address', 'chat.example.test');
      await pressButtonByText(tree, 'Connect to Server');
      await pressButtonByText(tree, "Don't have an account? Create one");
      await fillAccount();
      return {
        tree,
        fill,
        fillAccount,
        beginRegister,
        submit: () => findButtonByText(tree, 'Create Account')?.props,
        hasField: () =>
          tree.root.findAll(n => n.props.accessibilityLabel === 'Invite code')
            .length > 0,
      };
    }
    const sent = (server: string, invite?: string) => [
      server,
      'alice@example.test',
      'alice',
      'Ab1!abcdefgh',
      { ageConfirmed: true, termsAccepted: true, privacyAccepted: true },
      invite,
    ];

    it('requires the code when the server says so', async () => {
      const urls: string[] = [];
      const form = await openForm(async url => {
        urls.push(url);
        return required;
      });
      expect(urls).toEqual([`${HOST_A}/api/v1/server/capabilities`]);
      expect(form.submit()?.disabled).toBe(true);
      await form.fill('Invite code', '   ');
      expect(form.submit()?.disabled).toBe(true);
      await form.fill('Invite code', 'cvsi1.m.id.secret');
      expect(form.submit()?.disabled).toBe(false);
      await pressButtonByText(form.tree, 'Create Account');
      expect(form.beginRegister).toHaveBeenCalledWith(
        ...sent(HOST_A, 'cvsi1.m.id.secret'),
      );
    });

    it.each([
      ['the request fails', () => Promise.reject(new Error('timeout'))],
      ['the server is busy', async () => ({ ok: false, status: 503 })],
    ])('offers an optional code when %s', async (_name, answer) => {
      const form = await openForm(answer);
      expect(form.submit()?.disabled).toBe(false);
      await form.fill('Invite code', 'cvsi1.m.id.secret');
      await pressButtonByText(form.tree, 'Create Account');
      expect(form.beginRegister).toHaveBeenCalledWith(
        ...sent(HOST_A, 'cvsi1.m.id.secret'),
      );
    });

    it('shows no field on an older server without the endpoint', async () => {
      const form = await openForm(async () => ({ ok: false, status: 404 }));
      expect(form.hasField()).toBe(false);
      expect(form.submit()?.disabled).toBe(false);
    });

    it('does not carry an error from the selector to another form', async () => {
      const tree = await renderNode(
        <SafeAreaProvider>
          <SignIn />
        </SafeAreaProvider>,
      );
      await ReactTestRenderer.act(async () => {
        useSession.setState({ error: 'That invite code is not valid' });
      });
      await pressByA11yLabel(tree, 'Create New Account');
      await pressButtonByText(tree, 'Continue');
      expect(useSession.getState().error).toBeNull();
    });

    it('drops the code and the error when the server changes', async () => {
      const form = await openForm(async url =>
        url === `${HOST_A}/api/v1/server/capabilities`
          ? required
          : { ok: true, status: 200, json: async () => ({ auth: {} }) },
      );
      await form.fill('Invite code', 'cvsi1.m.id.secret');
      await ReactTestRenderer.act(async () => {
        useSession.setState({ error: 'That invite code is not valid' });
      });
      await pressButtonByText(form.tree, 'Change');
      await form.fill('Server address', 'other.example.test');
      await pressButtonByText(form.tree, 'Connect to Server');
      expect(form.hasField()).toBe(false);
      expect(useSession.getState().error).toBeNull();
      await form.fillAccount();
      await pressButtonByText(form.tree, 'Create Account');
      expect(form.beginRegister).toHaveBeenCalledWith(
        ...sent('https://other.example.test', undefined),
      );
    });
  });

  it('handles RegisterVerify code entry, Verify, Resend, and Back', async () => {
    const verifyRegistration = jest.fn(async () => {});
    const resendRegistrationCode = jest.fn(async () => {});
    const cancelRegistration = jest.fn(async () => {});
    useSession.setState({
      verifyRegistration,
      resendRegistrationCode,
      cancelRegistration,
    });

    const tree = await renderNode(
      <SafeAreaProvider>
        <RegisterVerify email="alice@example.test" />
      </SafeAreaProvider>,
    );
    expect(allText(tree)).toContain('alice@example.test');
    expect(findButtonByText(tree, 'Verify')?.props.disabled).toBe(true);

    await ReactTestRenderer.act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Verification code' })
        .props.onChangeText('123456');
    });
    expect(findButtonByText(tree, 'Verify')?.props.disabled).toBe(false);

    await pressButtonByText(tree, 'Verify');
    expect(verifyRegistration).toHaveBeenCalledWith('123456');

    await pressButtonByText(tree, 'Resend code');
    expect(resendRegistrationCode).toHaveBeenCalledTimes(1);

    await pressByA11yLabel(tree, 'Back');
    expect(cancelRegistration).toHaveBeenCalledTimes(1);
  });

  it('handles RecoveryVerify in token and code modes', async () => {
    const verifyRecovery = jest.fn(async () => {});
    const cancelRecovery = jest.fn();
    useSession.setState({ verifyRecovery, cancelRecovery });

    const tokenTree = await renderNode(
      <SafeAreaProvider>
        <RecoveryVerify email="alice@example.test" format="token" />
      </SafeAreaProvider>,
    );
    expect(allText(tokenTree)).toContain('Enter recovery key');
    await ReactTestRenderer.act(async () => {
      tokenTree.root
        .findByProps({ accessibilityLabel: 'Recovery key' })
        .props.onChangeText('tok-123456');
    });
    await pressButtonByText(tokenTree, 'Verify');
    expect(verifyRecovery).toHaveBeenCalledWith({ token: 'tok-123456' });

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const codeTree = await renderNode(
      <SafeAreaProvider>
        <RecoveryVerify email="alice@example.test" format="code" />
      </SafeAreaProvider>,
    );
    expect(allText(codeTree)).toContain('Enter recovery code');
    await ReactTestRenderer.act(async () => {
      codeTree.root
        .findByProps({ accessibilityLabel: 'Recovery code' })
        .props.onChangeText('654321');
    });
    await pressButtonByText(codeTree, 'Verify');
    expect(verifyRecovery).toHaveBeenCalledWith({ code: '654321' });

    await pressByA11yLabel(codeTree, 'Back');
    expect(cancelRecovery).toHaveBeenCalledTimes(1);
  });

  it('gates RecoveryReset submission behind data-loss acknowledgement checkbox', async () => {
    const completeRecoveryResetAccount = jest.fn(async () => {});
    const cancelRecovery = jest.fn();
    useSession.setState({ completeRecoveryResetAccount, cancelRecovery });

    const tree = await renderNode(
      <SafeAreaProvider>
        <RecoveryReset />
      </SafeAreaProvider>,
    );

    await ReactTestRenderer.act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New password' })
        .props.onChangeText('New-strong-password1');
    });
    expect(
      findButtonByText(tree, 'Reset password and keys')?.props.disabled,
    ).toBe(true);

    const checkbox = tree.root.findByProps({ accessibilityRole: 'checkbox' });
    expect(checkbox.props.accessibilityState).toEqual({ checked: false });
    await ReactTestRenderer.act(async () => {
      checkbox.props.onPress();
    });
    expect(
      tree.root.findByProps({ accessibilityRole: 'checkbox' }).props
        .accessibilityState,
    ).toEqual({ checked: true });
    expect(
      findButtonByText(tree, 'Reset password and keys')?.props.disabled,
    ).toBe(false);

    await pressButtonByText(tree, 'Reset password and keys');
    expect(completeRecoveryResetAccount).toHaveBeenCalledWith(
      'New-strong-password1',
    );

    await pressByA11yLabel(tree, 'Back');
    expect(cancelRecovery).toHaveBeenCalledTimes(1);
  });

  it('handles MfaCode in recovery mode and standard login mode', async () => {
    const verifyRecoveryMfa = jest.fn(async () => {});
    const cancelRecovery = jest.fn();
    const verifyMfa = jest.fn(async () => {});
    const sendMfaEmail = jest.fn(async () => {});
    const signOut = jest.fn(async () => {});
    useSession.setState({
      verifyRecoveryMfa,
      cancelRecovery,
      verifyMfa,
      sendMfaEmail,
      signOut,
    });

    const tree = await renderNode(
      <SafeAreaProvider>
        <MfaCode methods={['totp', 'email']} isRecovery />
      </SafeAreaProvider>,
    );
    await ReactTestRenderer.act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Authenticator code' })
        .props.onChangeText('123456');
    });
    await pressButtonByText(tree, 'Continue');
    expect(verifyRecoveryMfa).toHaveBeenCalledWith('totp', '123456');

    await pressButtonByText(tree, 'Back');
    expect(cancelRecovery).toHaveBeenCalledTimes(1);

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const loginTree = await renderNode(
      <SafeAreaProvider>
        <MfaCode methods={['email']} />
      </SafeAreaProvider>,
    );
    await pressButtonByText(loginTree, 'Email me a code');
    expect(sendMfaEmail).toHaveBeenCalledTimes(1);

    await ReactTestRenderer.act(async () => {
      loginTree.root
        .findByProps({ accessibilityLabel: 'Emailed code' })
        .props.onChangeText('654321');
    });
    await pressButtonByText(loginTree, 'Continue');
    expect(verifyMfa).toHaveBeenCalledWith('email', '654321');

    await pressButtonByText(loginTree, 'Back');
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});

describe('Home shell, tabs, and ServerDrawer', () => {
  const servers: ServerWithRole[] = [
    {
      id: 'srv-1',
      name: 'Alpha Guild',
      owner_id: 'u-1',
      allow_embedded_content: true,
      created_at: TS,
      updated_at: TS,
      role: 'owner',
      member_count: 10,
      online_count: 4,
    },
    {
      id: 'srv-2',
      name: 'Beta Lounge',
      owner_id: 'u-2',
      allow_embedded_content: true,
      created_at: TS,
      updated_at: TS,
      role: 'member',
      member_count: 3,
      online_count: 1,
    },
  ];

  function setupShellStores() {
    useServerStore
      .getState()
      .setFolders([{ id: 'fld-1', name: 'Work', serverIds: ['srv-1'] }]);
    useChannelStore.getState().setChannels('srv-1', [
      {
        id: 'ch-1',
        server_id: 'srv-1',
        name: 'general',
        type: 'text',
        position: 0,
        created_at: TS,
        updated_at: TS,
      },
      {
        id: 'ch-2',
        server_id: 'srv-1',
        name: 'voice-room',
        type: 'voice',
        position: 1,
        created_at: TS,
        updated_at: TS,
      },
    ]);
    useMemberStore.getState().setMembers('srv-1', [
      {
        userId: 'u-1',
        username: 'alice',
        displayName: 'Alice',
        status: 'online',
        roles: [],
      },
    ]);
    useUnreadStore.getState().setUnread('ch-1', 4, 1);
  }

  it('navigates Home tabs, toggles folders, opens ServerDrawer, switches themes/density/status, and logs out', async () => {
    setupShellStores();
    const signOut = jest.fn(async () => {});
    const api = {
      conversations: jest.fn(async () => []),
      listServers: jest.fn(async () => servers),
      getMe: jest.fn(async () => ({
        id: 'u-1',
        email: 'alice@example.test',
        username: 'alice',
        displayName: 'Alice',
        colorScheme: 'leviathan',
        emailVerified: true,
      })),
    } as unknown as ConcordApi;

    useSession.setState({
      stage: { kind: 'signed_in', userId: 'u-1' },
      api,
      signOut,
    });
    useUIStore.getState().setConnectionState('offline');

    const tree = await renderNode(
      <SafeAreaProvider>
        <Home />
      </SafeAreaProvider>,
    );

    expect(allText(tree)).toContain('Messages');
    expect(allText(tree)).toContain('4');
    expect(allText(tree)).toContain('Offline — check your connection');

    await pressByA11yLabel(tree, 'Retry connection');
    expect(useUIStore.getState().connectionState).toBe('offline');

    // Switch to Servers tab -> expand folder -> select server -> opens ServerDrawer
    await pressButtonByText(tree, 'Servers');
    expect(api.listServers).toHaveBeenCalledTimes(1);
    expect(allText(tree)).toContain('Work');
    expect(allText(tree)).toContain('Beta Lounge');
    expect(allText(tree)).not.toContain('Alpha Guild');

    await pressButtonByText(tree, 'Work');
    expect(useUIStore.getState().expandedFolderIds['fld-1']).toBe(true);
    expect(allText(tree)).toContain('Alpha Guild');

    await pressButtonByText(tree, 'Alpha Guild');
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Alpha Guild drawer' }),
    ).toBeDefined();
    expect(allText(tree)).toContain('general');
    expect(allText(tree)).toContain('voice-room');

    await pressButtonByText(tree, 'Members');
    expect(allText(tree)).toContain('Alice');

    await pressButtonByText(tree, 'Channels');
    await pressByA11yLabel(tree, 'Close drawer');
    expect(
      tree.root.findAllByProps({ accessibilityLabel: 'Alpha Guild drawer' }),
    ).toHaveLength(0);

    // Switch to Alerts tab and toggle filter chips
    await pressButtonByText(tree, 'Alerts');
    expect(allText(tree)).toContain(
      'Mentions, replies, and friend requests will appear here.',
    );
    await pressButtonByText(tree, 'Mentions');
    expect(allText(tree)).toContain('No mentions notifications right now.');

    // Switch to You tab -> open Appearance settings for theme & density, test status and Log out
    await pressButtonByText(tree, 'You');
    expect(api.getMe).toHaveBeenCalled();
    expect(allText(tree)).toContain('@alice');

    await pressByA11yLabel(tree, 'Appearance');
    await pressByA11yLabel(tree, 'Leviathan theme');
    expect(useUIStore.getState().theme).toBe('leviathan');
    await pressByA11yLabel(tree, 'Fox Den theme');
    expect(useUIStore.getState().theme).toBe('foxden');
    await pressByA11yLabel(tree, 'Hacker theme');
    expect(useUIStore.getState().theme).toBe('hacker');

    await pressButtonByText(tree, 'Compact');
    expect(useUIStore.getState().density).toBe('compact');

    await pressByA11yLabel(tree, 'Back');
    await pressButtonByText(tree, 'DND');
    expect(useUIStore.getState().presenceStatus).toBe('dnd');

    await pressButtonByText(tree, 'Log out');
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('renders ServersTab empty state and AlertsTab standalone', async () => {
    const serversTree = await renderNode(
      <ServersTab onSelectServer={jest.fn()} />,
    );
    expect(allText(serversTree)).toContain('No servers yet');

    await ReactTestRenderer.act(async () => {
      mounted?.unmount();
    });
    mounted = null;

    const alertsTree = await renderNode(<AlertsTab />);
    await pressButtonByText(alertsTree, 'Unread');
    expect(allText(alertsTree)).toContain('No unread notifications right now.');
  });

  it('handles ServerDrawer channel selection, empty states, and non-reduced-motion animation', async () => {
    const timingSpy = jest.spyOn(Animated, 'timing').mockReturnValue({
      start: jest.fn(),
      stop: jest.fn(),
      reset: jest.fn(),
    } as unknown as Animated.CompositeAnimation);
    reduceMotionSpy.mockResolvedValueOnce(false);

    const onClose = jest.fn();
    const onSelectChannel = jest.fn();
    const srv = servers[0];
    useChannelStore.getState().setChannels(srv.id, [
      {
        id: 'ch-1',
        server_id: srv.id,
        name: 'general',
        type: 'text',
        position: 0,
        created_at: TS,
        updated_at: TS,
      },
    ]);
    usePermissionStore
      .getState()
      .setServerPermissions(srv.id, VIEW_TEXT_CHANNELS + READ_MESSAGE_HISTORY);

    const tree = await renderNode(
      <ServerDrawer
        visible
        server={srv}
        onClose={onClose}
        onSelectChannel={onSelectChannel}
      />,
    );
    expect(timingSpy).toHaveBeenCalled();

    await pressButtonByText(tree, 'general');
    expect(onSelectChannel).toHaveBeenCalledWith('ch-1');
    expect(onClose).toHaveBeenCalledTimes(1);

    await pressButtonByText(tree, 'Members');
    expect(allText(tree)).toContain('No members loaded');

    await pressByA11yLabel(tree, 'Dismiss server drawer');
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('invokes wsClient.connect() when Retry is pressed on the offline banner in Home', async () => {
    const wsConnectSpy = jest
      .spyOn(
        require('../core/MobileWebSocketClient').MobileWebSocketClient.prototype,
        'connect',
      )
      .mockImplementation(() => {});
    const wsDisconnectSpy = jest
      .spyOn(
        require('../core/MobileWebSocketClient').MobileWebSocketClient.prototype,
        'disconnect',
      )
      .mockImplementation(() => {});

    try {
      const api = {
        apiOrigin: 'https://api.example.test',
        authGeneration: 1,
        accessToken: 'tok',
        wsReconnect: { active: true, assertCanOpen: jest.fn(), recordOverload: jest.fn() },
        wsTicket: jest.fn(async () => 'ticket-1'),
        wsUrl: jest.fn((t: string) => `wss://api.example.test/api/v1/ws?ticket=${t}`),
        listDmConversations: jest.fn(async () => []),
        listFriends: jest.fn(async () => []),
        listFriendRequests: jest.fn(async () => ({ incoming: [], outgoing: [] })),
        listServers: jest.fn(async () => []),
        listServerFolders: jest.fn(async () => []),
      } as unknown as ConcordApi;

      useSession.setState({
        stage: { kind: 'signed_in', userId: 'u-retry' },
        api,
        signOut: jest.fn(async () => {}),
      });

      const tree = await renderNode(
        <SafeAreaProvider>
          <Home />
        </SafeAreaProvider>,
      );

      expect(wsConnectSpy).toHaveBeenCalledTimes(1);

      await ReactTestRenderer.act(async () => {
        useUIStore.getState().setConnectionState('offline');
        await Promise.resolve();
      });
      await pressByA11yLabel(tree, 'Retry connection');

      expect(wsConnectSpy).toHaveBeenCalledTimes(2);
      // The client owns the state: a Retry it refuses must stay retryable.
      expect(useUIStore.getState().connectionState).toBe('offline');
    } finally {
      wsConnectSpy.mockRestore();
      wsDisconnectSpy.mockRestore();
    }
  });
});
