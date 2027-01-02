/**
 * Component tests for AccountSettingsScreen:
 * - Current email, verified status, and pending email badge
 * - PostRecoveryCooldownBanner rendering & disabling controls while active
 * - Email change happy path: begin -> confirm -> adoptContinuationSession -> getMe() refresh
 * - Missing / failed continuation token adoption calls failClosedToReauth
 * - 403 secondary_mfa_required opens SecondaryMfaStep and resubmits cleanly
 * - 403 post_recovery_cooldown updates useAccountRecoveryStore
 * - 403 sso_reauth_required / sso_reauth_not_allowed displays SSO fallback guidance
 * - 401 clears current password
 * - App Lock (useSecurityStore locked: true) clears sensitive password/code state
 */
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('../ConcordCrypto', () => ({
  nativeErrorCode: jest.fn(() => null),
  deriveSplitCredential: jest.fn(async () => ({
    authProofBase64Url: 'proof-base64url',
    wrapKeyHandle: 'wrap-handle',
    preferencesKeyHandle: 'prefs-handle',
  })),
}));

jest.mock('../e2ee/splitCredential', () => ({
  fetchCredentialSettings: jest.fn(async () => ({
    descriptor: {
      text: 'desc-text',
      realm: 'chat.example.com',
      generation: 1,
    },
  })),
  releaseBestEffort: jest.fn(),
}));

jest.mock('../core/sso', () => ({
  isSsoSupported: jest.fn(() => false),
}));

jest.mock('../core/passkey', () => ({
  isPasskeyMfaSupported: jest.fn(() => false),
}));

import { deriveSplitCredential } from '../ConcordCrypto';
import { ApiError } from '../core/ConcordApi';
import { isSsoSupported } from '../core/sso';
import {
  fetchCredentialSettings,
  releaseBestEffort,
} from '../e2ee/splitCredential';
import { useSession } from '../state/session';
import { useAccountRecoveryStore } from '../stores/accountRecoveryStore';
import { useProfileStore } from '../stores/profileStore';
import { useSecurityStore } from '../stores/securityStore';
import { AccountSettingsScreen } from '../ui/AccountSettingsScreen';

const mockedDerive = jest.mocked(deriveSplitCredential);
const mockedFetchSettings = jest.mocked(fetchCredentialSettings);
const mockedRelease = jest.mocked(releaseBestEffort);
const mockedIsSsoSupported = jest.mocked(isSsoSupported);

function textContent(node: ReactTestRenderer.ReactTestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : textContent(child)))
    .join('');
}

function hasText(
  tree: ReactTestRenderer.ReactTestRenderer,
  target: string,
): boolean {
  return textContent(tree.root).includes(target);
}

function makeMockApi() {
  return {
    apiOrigin: 'https://chat.example.com',
    beginPrimaryEmailChange: jest.fn(async () => ({
      change_id: 'chg-1',
    })),
    confirmPrimaryEmailChange: jest.fn(async () => ({
      access_token: 'new-access',
      refresh_token: 'new-refresh',
    })),
    sendSecondaryMfaCode: jest.fn(async () => ({
      retry_after: '30',
    })),
    getMe: jest.fn(async () => ({
      id: 'user-1',
      email: 'new@example.com',
      username: 'alice',
      emailVerified: true,
      pendingEmail: null,
    })),
  };
}

function apiErrorWithDetails(
  status: number,
  code: string,
  details?: Record<string, unknown>,
): ApiError {
  return new ApiError(status, code, undefined, null, details);
}

describe('AccountSettingsScreen', () => {
  let api: ReturnType<typeof makeMockApi>;
  let adoptContinuationSession: jest.Mock;
  let failClosedToReauth: jest.Mock;
  let applyProfileRecoveryMetadata: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
    jest.clearAllMocks();

    api = makeMockApi();
    adoptContinuationSession = jest.fn(async () => true);
    failClosedToReauth = jest.fn(async () => undefined);
    applyProfileRecoveryMetadata = jest.fn();
    mockedIsSsoSupported.mockReturnValue(false);

    useSession.setState({
      api: api as unknown as ReturnType<typeof useSession.getState>['api'],
      identity: 'id-handle' as unknown as ReturnType<
        typeof useSession.getState
      >['identity'],
      preferencesKeyHandle: null,
      stage: { kind: 'signed_in', userId: 'user-1' } as ReturnType<
        typeof useSession.getState
      >['stage'],
      adoptContinuationSession,
      failClosedToReauth,
      applyProfileRecoveryMetadata,
    } as Partial<ReturnType<typeof useSession.getState>>);

    useProfileStore.setState({
      profile: {
        id: 'user-1',
        email: 'old@example.com',
        username: 'alice',
        emailVerified: true,
        pendingEmail: 'pending@example.com',
      },
      loading: false,
      error: null,
    });

    useAccountRecoveryStore.getState().reset();
    useSecurityStore.setState({ locked: false });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('displays current email, verified status, and pending email badge', async () => {
    const onBack = jest.fn();
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(<AccountSettingsScreen onBack={onBack} />);
    });

    expect(hasText(tree, 'old@example.com')).toBe(true);
    expect(hasText(tree, 'Verified')).toBe(true);
    expect(hasText(tree, 'Pending email: pending@example.com')).toBe(true);

    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Back' }).props.onPress();
    });
    expect(onBack).toHaveBeenCalledTimes(1);

    await act(async () => {
      tree.unmount();
    });
  });

  it('renders PostRecoveryCooldownBanner and disables controls when cooldown is active', async () => {
    useAccountRecoveryStore
      .getState()
      .setCooldown('2027-01-01T02:00:00.000Z', 'post_recovery_cooldown');

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountSettingsScreen onBack={jest.fn()} />,
      );
    });

    expect(hasText(tree, 'Security cooldown active')).toBe(true);
    expect(
      tree.root.findByProps({ accessibilityLabel: 'New email address' }).props
        .editable,
    ).toBe(false);
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Current password' }).props
        .editable,
    ).toBe(false);
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Send verification code' })
        .props.disabled,
    ).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('completes the email change happy path (begin -> confirm -> adoptContinuationSession -> getMe)', async () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountSettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New email address' })
        .props.onChangeText('new@example.com');
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('CorrectHorse!12');
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });

    expect(mockedFetchSettings).toHaveBeenCalledWith(
      'old@example.com',
      expect.objectContaining({ savedServer: 'https://chat.example.com' }),
    );
    expect(mockedDerive).toHaveBeenCalledWith(
      'CorrectHorse!12',
      'desc-text',
      'chat.example.com',
    );
    expect(mockedRelease).toHaveBeenCalledWith('wrap-handle', 'prefs-handle');
    expect(api.beginPrimaryEmailChange).toHaveBeenCalledWith({
      new_email: 'new@example.com',
      password: 'proof-base64url',
    });
    expect(
      hasText(tree, 'Verification code sent to your new email address.'),
    ).toBe(true);

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Verification code' })
        .props.onChangeText('123456');
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm email change' })
        .props.onPress();
    });

    expect(api.confirmPrimaryEmailChange).toHaveBeenCalledWith({
      change_id: 'chg-1',
      code: '123456',
    });
    expect(adoptContinuationSession).toHaveBeenCalledWith(
      {
        access_token: 'new-access',
        refresh_token: 'new-refresh',
      },
      api,
    );
    expect(api.getMe).toHaveBeenCalledTimes(1);
    expect(applyProfileRecoveryMetadata).toHaveBeenCalledWith(
      api,
      expect.objectContaining({ email: 'new@example.com' }),
    );
    expect(useProfileStore.getState().profile?.email).toBe('new@example.com');
    expect(hasText(tree, 'Primary email updated.')).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('calls failClosedToReauth when continuation tokens are missing or adoption fails', async () => {
    api.confirmPrimaryEmailChange.mockResolvedValueOnce(
      {} as { access_token: string; refresh_token: string },
    );

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountSettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New email address' })
        .props.onChangeText('new@example.com');
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('CorrectHorse!12');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Verification code' })
        .props.onChangeText('654321');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm email change' })
        .props.onPress();
    });

    expect(adoptContinuationSession).not.toHaveBeenCalled();
    expect(failClosedToReauth).toHaveBeenCalledWith(
      'Your email was updated. Please sign in again.',
      api,
    );

    // Second run: valid tokens, but adoption returns false
    failClosedToReauth.mockClear();
    adoptContinuationSession.mockResolvedValueOnce(false);
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Verification code' })
        .props.onChangeText('654321');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm email change' })
        .props.onPress();
    });
    expect(adoptContinuationSession).toHaveBeenCalledTimes(1);
    expect(failClosedToReauth).toHaveBeenCalledWith(
      'Your email was updated. Please sign in again.',
      api,
    );

    await act(async () => {
      tree.unmount();
    });
  });

  it('opens SecondaryMfaStep on 403 secondary_mfa_required and resubmits cleanly', async () => {
    api.beginPrimaryEmailChange
      .mockRejectedValueOnce(
        apiErrorWithDetails(403, 'secondary_mfa_required', {
          secondary_challenge_id: 'sec-1',
          secondary_methods: ['totp'],
        }),
      )
      .mockResolvedValueOnce({ change_id: 'chg-sec' });

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountSettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New email address' })
        .props.onChangeText('new@example.com');
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('CorrectHorse!12');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });

    expect(hasText(tree, 'Additional verification required')).toBe(true);

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: '6-digit authenticator code' })
        .props.onChangeText('999888');
    });
    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Verify' }).props.onPress();
    });

    expect(api.beginPrimaryEmailChange).toHaveBeenNthCalledWith(2, {
      new_email: 'new@example.com',
      password: 'proof-base64url',
      secondary_challenge_id: 'sec-1',
      secondary_mfa: {
        method: 'totp',
        code: '999888',
      },
    });
    expect(
      hasText(tree, 'Verification code sent to your new email address.'),
    ).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('updates useAccountRecoveryStore on 403 post_recovery_cooldown', async () => {
    const cooldownUntil = '2027-01-01T04:00:00.000Z';
    api.beginPrimaryEmailChange.mockRejectedValueOnce(
      apiErrorWithDetails(403, 'post_recovery_cooldown', {
        cooldown_until: cooldownUntil,
      }),
    );

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountSettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New email address' })
        .props.onChangeText('new@example.com');
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('CorrectHorse!12');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });

    expect(useAccountRecoveryStore.getState().cooldownUntil).toBe(cooldownUntil);
    expect(
      hasText(tree, 'Email changes are temporarily paused after account recovery.'),
    ).toBe(true);
    expect(hasText(tree, 'Security cooldown active')).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('displays capability-gated SSO guidance on 403 sso_reauth_required and sso_reauth_not_allowed', async () => {
    api.beginPrimaryEmailChange
      .mockRejectedValueOnce(apiErrorWithDetails(403, 'sso_reauth_required'))
      .mockRejectedValueOnce(
        apiErrorWithDetails(403, 'sso_reauth_not_allowed'),
      );

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountSettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New email address' })
        .props.onChangeText('new@example.com');
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('CorrectHorse!12');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });
    expect(
      hasText(tree, 'Native SSO re-authentication is not yet available'),
    ).toBe(true);

    mockedIsSsoSupported.mockReturnValue(true);
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('CorrectHorse!12');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });
    expect(
      hasText(
        tree,
        'Complete SSO re-authentication on the web Recovery Portal or Desktop app',
      ),
    ).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('clears current password on 401 and clears sensitive state on App Lock', async () => {
    api.beginPrimaryEmailChange.mockRejectedValueOnce(
      apiErrorWithDetails(401, 'invalid_credentials'),
    );

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountSettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New email address' })
        .props.onChangeText('new@example.com');
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('WrongPass!1234');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });

    expect(hasText(tree, 'Your current password was not accepted.')).toBe(true);
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Current password' }).props
        .value,
    ).toBe('');

    // Re-populate password & MFA code, then engage App Lock
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('SecretAgain!12');
      tree.root
        .findByProps({ accessibilityLabel: 'Authenticator code (optional)' })
        .props.onChangeText('123456');
    });
    await act(async () => {
      useSecurityStore.setState({ locked: true });
    });

    expect(
      tree.root.findByProps({ accessibilityLabel: 'Current password' }).props
        .value,
    ).toBe('');
    expect(
      tree.root.findByProps({
        accessibilityLabel: 'Authenticator code (optional)',
      }).props.value,
    ).toBe('');

    await act(async () => {
      tree.unmount();
    });
  });

  it('validates empty email, password, and confirm code inputs and handles cancel/errors', async () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountSettingsScreen onBack={jest.fn()} />,
      );
    });

    // Invalid email
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New email address' })
        .props.onChangeText('not-an-email');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });
    expect(hasText(tree, 'Enter a valid new email address.')).toBe(true);

    // Missing password
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New email address' })
        .props.onChangeText('valid@example.com');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });
    expect(hasText(tree, 'Enter your current password.')).toBe(true);

    // Advance to confirm step
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('ValidPass!123');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });

    // Empty code
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm email change' })
        .props.onPress();
    });
    expect(
      hasText(tree, 'Enter the 6-digit verification code sent to your new email.'),
    ).toBe(true);

    // Definite 4xx confirm API rejection remains retryable with inline error
    api.confirmPrimaryEmailChange.mockRejectedValueOnce(
      apiErrorWithDetails(400, 'invalid_code'),
    );
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Verification code' })
        .props.onChangeText('000000');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm email change' })
        .props.onPress();
    });
    expect(failClosedToReauth).not.toHaveBeenCalled();
    expect(hasText(tree, 'Confirm email change')).toBe(true);

    // Ambiguous transport error during confirm fails closed to re-auth
    api.confirmPrimaryEmailChange.mockRejectedValueOnce(
      new Error('Network dropped'),
    );
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm email change' })
        .props.onPress();
    });
    expect(failClosedToReauth).toHaveBeenCalledWith(
      'Your email was updated. Please sign in again.',
      api,
    );

    // Cancel returns to begin step
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Cancel email change' })
        .props.onPress();
    });
    expect(hasText(tree, 'Send verification code')).toBe(true);

    // Unverified profile without pending email
    await act(async () => {
      useProfileStore.setState({
        profile: {
          id: 'user-1',
          email: 'unverified@example.com',
          username: 'alice',
          emailVerified: false,
          pendingEmail: null,
        },
      });
    });
    expect(hasText(tree, 'Not verified')).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('shows SSO guidance instead of password form for SSO-only accounts', async () => {
    useProfileStore.setState({
      profile: {
        id: 'user-sso',
        email: 'sso@example.com',
        username: 'sso_user',
        authProvider: 'google',
        hasPassword: false,
      },
      loading: false,
      error: null,
    });

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountSettingsScreen onBack={jest.fn()} />,
      );
    });

    expect(
      hasText(tree, 'Native SSO re-authentication is not yet available'),
    ).toBe(true);
    expect(hasText(tree, 'Send verification code')).toBe(false);

    await act(async () => {
      tree.unmount();
    });
  });

  it('calls failClosedToReauth on ambiguous confirm 5xx even after unmount', async () => {
    let rejectConfirm!: (err: unknown) => void;
    api.confirmPrimaryEmailChange.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectConfirm = reject;
        }),
    );

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountSettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New email address' })
        .props.onChangeText('new@example.com');
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('CorrectHorse!12');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Verification code' })
        .props.onChangeText('123456');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm email change' })
        .props.onPress();
    });
    await act(async () => {
      tree.unmount();
    });
    await act(async () => {
      rejectConfirm(apiErrorWithDetails(503, 'upstream_timeout'));
      await Promise.resolve();
    });

    expect(failClosedToReauth).toHaveBeenCalledWith(
      'Your email was updated. Please sign in again.',
      api,
    );
  });
});
