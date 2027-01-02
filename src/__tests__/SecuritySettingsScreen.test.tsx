/**
 * Component tests for SecuritySettingsScreen (hosting PasswordChangeSection
 * and ForgotPasswordInSessionFlow):
 * - Toggles between PasswordChangeSection and ForgotPasswordInSessionFlow
 * - SSO-only account (hasPassword: false) shows provider-managed guidance
 * - Password change validation (weak password / mismatch)
 * - Password change happy path (completePasswordChange)
 * - secondary_mfa_required, post_recovery_cooldown, ambiguous_failure, 401 clears current password
 * - In-session forgot-password flow (sendForgotPasswordEmailCode -> code + ack + new password -> performForgotPasswordReset -> completeForgotPasswordReset)
 * - App Lock clears sensitive inputs immediately
 */
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('../ConcordCrypto', () => ({
  nativeErrorCode: jest.fn(() => null),
  publicKeySpki: jest.fn(async () => 'spki-base64'),
}));

jest.mock('../e2ee/passwordChange', () => ({
  performPasswordChange: jest.fn(),
  performForgotPasswordReset: jest.fn(),
}));

jest.mock('../e2ee/splitCredential', () => ({
  fetchCredentialSettings: jest.fn(async () => ({
    descriptor: {
      text: 'desc-text',
      realm: 'chat.example.com',
      generation: 2,
    },
  })),
}));

jest.mock('../core/sso', () => ({
  isSsoSupported: jest.fn(() => false),
}));

jest.mock('../core/passkey', () => ({
  isPasskeyMfaSupported: jest.fn(() => false),
}));

import {
  performForgotPasswordReset,
  performPasswordChange,
} from '../e2ee/passwordChange';
import { useSession } from '../state/session';
import { useAccountRecoveryStore } from '../stores/accountRecoveryStore';
import { useProfileStore } from '../stores/profileStore';
import { useSecurityStore } from '../stores/securityStore';
import { SecuritySettingsScreen } from '../ui/SecuritySettingsScreen';

const mockedPerformPasswordChange = jest.mocked(performPasswordChange);
const mockedPerformForgotReset = jest.mocked(performForgotPasswordReset);

const STRONG_PASSWORD = 'NewStrongPassword!99';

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
    sendForgotPasswordEmailCode: jest.fn(async () => ({
      challenge_id: 'fp-chal-1',
      masked_email: 'a***@example.com',
    })),
    sendSecondaryMfaCode: jest.fn(async () => ({
      retry_after: '30',
    })),
  };
}

describe('SecuritySettingsScreen', () => {
  let api: ReturnType<typeof makeMockApi>;
  let completePasswordChange: jest.Mock;
  let completeForgotPasswordReset: jest.Mock;
  let failClosedToReauth: jest.Mock;
  let enterAccountRecoveryLockdown: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
    jest.clearAllMocks();

    api = makeMockApi();
    completePasswordChange = jest.fn(async () => true);
    completeForgotPasswordReset = jest.fn(async () => true);
    failClosedToReauth = jest.fn(async () => undefined);
    enterAccountRecoveryLockdown = jest.fn(async () => undefined);

    useSession.setState({
      api: api as unknown as ReturnType<typeof useSession.getState>['api'],
      identity: 'id-handle' as unknown as ReturnType<
        typeof useSession.getState
      >['identity'],
      preferencesKeyHandle: null,
      stage: { kind: 'signed_in', userId: 'user-1' } as ReturnType<
        typeof useSession.getState
      >['stage'],
      completePasswordChange,
      completeForgotPasswordReset,
      failClosedToReauth,
      enterAccountRecoveryLockdown,
    } as Partial<ReturnType<typeof useSession.getState>>);

    useProfileStore.setState({
      profile: {
        id: 'user-1',
        email: 'alice@example.com',
        username: 'alice',
        hasPassword: true,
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

  it('shows provider-managed guidance for SSO-only accounts (hasPassword: false)', async () => {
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
        <SecuritySettingsScreen onBack={jest.fn()} />,
      );
    });

    expect(hasText(tree, 'Password managed by your SSO provider')).toBe(true);
    expect(hasText(tree, 'Native SSO re-authentication is not available')).toBe(
      true,
    );
    expect(hasText(tree, 'Update password')).toBe(false);

    await act(async () => {
      tree.unmount();
    });
  });

  it('validates weak password and mismatch before calling performPasswordChange', async () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecuritySettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('OldPass!1234');
      tree.root
        .findByProps({ accessibilityLabel: 'New password' })
        .props.onChangeText('short');
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm new password' })
        .props.onChangeText('short');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Update password' })
        .props.onPress();
    });
    expect(hasText(tree, 'Use at least 12 characters')).toBe(true);
    expect(mockedPerformPasswordChange).not.toHaveBeenCalled();

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New password' })
        .props.onChangeText(STRONG_PASSWORD);
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm new password' })
        .props.onChangeText('DifferentStrong!99');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Update password' })
        .props.onPress();
    });
    expect(hasText(tree, 'New passwords do not match.')).toBe(true);
    expect(mockedPerformPasswordChange).not.toHaveBeenCalled();

    await act(async () => {
      tree.unmount();
    });
  });

  it('completes password change happy path and handles secondary_mfa_required, cooldown, ambiguous_failure, and 401', async () => {
    mockedPerformPasswordChange.mockResolvedValueOnce({
      kind: 'accepted',
    } as Awaited<ReturnType<typeof performPasswordChange>>);

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecuritySettingsScreen onBack={jest.fn()} />,
      );
    });

    const fillValid = async () => {
      await act(async () => {
        tree.root
          .findByProps({ accessibilityLabel: 'Current password' })
          .props.onChangeText('OldStrongPass!1');
        tree.root
          .findByProps({ accessibilityLabel: 'New password' })
          .props.onChangeText(STRONG_PASSWORD);
        tree.root
          .findByProps({ accessibilityLabel: 'Confirm new password' })
          .props.onChangeText(STRONG_PASSWORD);
      });
    };

    // Happy path
    await fillValid();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Update password' })
        .props.onPress();
    });
    expect(mockedPerformPasswordChange).toHaveBeenCalledTimes(1);
    expect(completePasswordChange).toHaveBeenCalledWith(
      { kind: 'accepted' },
      api,
    );
    expect(hasText(tree, 'Password updated.')).toBe(true);

    // 401 clears current password
    mockedPerformPasswordChange.mockResolvedValueOnce({
      kind: 'refused',
      status: 401,
      code: 'invalid_credentials',
      message: 'Bad password',
    } as Awaited<ReturnType<typeof performPasswordChange>>);
    await fillValid();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Update password' })
        .props.onPress();
    });
    expect(
      hasText(
        tree,
        'Your current password was not accepted. Check it and try again.',
      ),
    ).toBe(true);
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Current password' }).props
        .value,
    ).toBe('');

    // secondary_mfa_required opens SecondaryMfaStep and resubmits
    mockedPerformPasswordChange
      .mockResolvedValueOnce({
        kind: 'secondary_mfa_required',
        details: {
          challenge_id: 'sec-pw-1',
          methods: ['totp'],
        },
      } as Awaited<ReturnType<typeof performPasswordChange>>)
      .mockResolvedValueOnce({
        kind: 'accepted',
      } as Awaited<ReturnType<typeof performPasswordChange>>);
    await fillValid();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Update password' })
        .props.onPress();
    });
    expect(hasText(tree, 'Additional verification required')).toBe(true);
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: '6-digit authenticator code' })
        .props.onChangeText('112233');
    });
    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Verify' }).props.onPress();
    });
    expect(mockedPerformPasswordChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        secondaryChallengeId: 'sec-pw-1',
        secondaryMfa: { method: 'totp', code: '112233' },
      }),
    );

    // ambiguous_failure calls failClosedToReauth
    mockedPerformPasswordChange.mockResolvedValueOnce({
      kind: 'ambiguous_failure',
      message: 'State uncertain, please sign in again.',
    } as Awaited<ReturnType<typeof performPasswordChange>>);
    await fillValid();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Update password' })
        .props.onPress();
    });
    expect(failClosedToReauth).toHaveBeenCalledWith(
      'State uncertain, please sign in again.',
      api,
    );

    // post_recovery_cooldown updates useAccountRecoveryStore
    const cooldownUntil = '2027-01-01T03:00:00.000Z';
    mockedPerformPasswordChange.mockResolvedValueOnce({
      kind: 'cooldown',
      cooldownUntil,
    } as Awaited<ReturnType<typeof performPasswordChange>>);
    await fillValid();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Update password' })
        .props.onPress();
    });
    expect(useAccountRecoveryStore.getState().cooldownUntil).toBe(cooldownUntil);
    expect(hasText(tree, 'Security cooldown active')).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('toggles to ForgotPasswordInSessionFlow and completes reset', async () => {
    mockedPerformForgotReset.mockResolvedValueOnce({
      kind: 'accepted',
    } as Awaited<ReturnType<typeof performForgotPasswordReset>>);

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecuritySettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Forgot your password?' })
        .props.onPress();
    });
    expect(hasText(tree, 'Reset Password')).toBe(true);

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });
    expect(api.sendForgotPasswordEmailCode).toHaveBeenCalledTimes(1);
    expect(hasText(tree, 'a***@example.com')).toBe(true);

    // Reset button is disabled until acknowledgment checkbox is checked
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Reset password' }).props
        .disabled,
    ).toBe(true);

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Email verification code' })
        .props.onChangeText('778899');
      tree.root
        .findByProps({ accessibilityLabel: 'New password' })
        .props.onChangeText(STRONG_PASSWORD);
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm new password' })
        .props.onChangeText(STRONG_PASSWORD);
      tree.root.findByProps({ accessibilityRole: 'checkbox' }).props.onPress();
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Reset password' })
        .props.onPress();
    });

    expect(mockedPerformForgotReset).toHaveBeenCalledWith(
      expect.objectContaining({
        newPassword: STRONG_PASSWORD,
        realm: 'chat.example.com',
        accountKeyGeneration: 3,
        acknowledgeDataLoss: true,
        supplementalMfa: {
          method: 'email_code',
          challenge_id: 'fp-chal-1',
          code: '778899',
        },
      }),
    );
    expect(completeForgotPasswordReset).toHaveBeenCalledWith(
      { kind: 'accepted' },
      api,
    );
    // Returns back to PasswordChangeSection after completion
    expect(hasText(tree, 'Change Password')).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('handles ForgotPasswordInSessionFlow secondary_mfa_required, cooldown, sso_reauth_required, ambiguous_failure, and cancel', async () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecuritySettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Forgot your password?' })
        .props.onPress();
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });

    const fillResetForm = async () => {
      await act(async () => {
        tree.root
          .findByProps({ accessibilityLabel: 'Email verification code' })
          .props.onChangeText('778899');
        tree.root
          .findByProps({ accessibilityLabel: 'New password' })
          .props.onChangeText(STRONG_PASSWORD);
        tree.root
          .findByProps({ accessibilityLabel: 'Confirm new password' })
          .props.onChangeText(STRONG_PASSWORD);
        const checkbox = tree.root.findByProps({
          accessibilityRole: 'checkbox',
        });
        if (!checkbox.props.accessibilityState.checked) {
          checkbox.props.onPress();
        }
      });
    };

    // secondary_mfa_required
    mockedPerformForgotReset
      .mockResolvedValueOnce({
        kind: 'secondary_mfa_required',
        details: {
          challenge_id: 'fp-sec-1',
          methods: ['totp'],
        },
      } as Awaited<ReturnType<typeof performForgotPasswordReset>>)
      .mockResolvedValueOnce({
        kind: 'refused',
        status: 400,
        code: 'invalid_code',
        message: 'Invalid email code',
      } as Awaited<ReturnType<typeof performForgotPasswordReset>>);

    await fillResetForm();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Reset password' })
        .props.onPress();
    });
    expect(hasText(tree, 'Additional verification required')).toBe(true);
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: '6-digit authenticator code' })
        .props.onChangeText('123456');
    });
    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Verify' }).props.onPress();
    });
    expect(hasText(tree, 'Invalid email code')).toBe(true);
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Cancel verification' })
        .props.onPress();
    });

    // sso_reauth_required
    mockedPerformForgotReset.mockResolvedValueOnce({
      kind: 'sso_reauth_required',
    } as Awaited<ReturnType<typeof performForgotPasswordReset>>);
    await fillResetForm();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Reset password' })
        .props.onPress();
    });
    expect(hasText(tree, 'SSO re-authentication')).toBe(true);

    // ambiguous_failure
    mockedPerformForgotReset.mockResolvedValueOnce({
      kind: 'ambiguous_failure',
      message: 'Please sign in again after reset.',
    } as Awaited<ReturnType<typeof performForgotPasswordReset>>);
    await fillResetForm();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Reset password' })
        .props.onPress();
    });
    expect(failClosedToReauth).toHaveBeenCalledWith(
      'Please sign in again after reset.',
      api,
    );

    // cooldown
    const cooldownUntil = '2027-01-01T05:00:00.000Z';
    mockedPerformForgotReset.mockResolvedValueOnce({
      kind: 'cooldown',
      cooldownUntil,
    } as Awaited<ReturnType<typeof performForgotPasswordReset>>);
    await fillResetForm();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Reset password' })
        .props.onPress();
    });
    expect(useAccountRecoveryStore.getState().cooldownUntil).toBe(cooldownUntil);
    expect(hasText(tree, 'Security cooldown active')).toBe(true);

    // cancel returns to PasswordChangeSection
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Cancel password reset' })
        .props.onPress();
    });
    expect(hasText(tree, 'Change Password')).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('handles PasswordChangeSection sso_reauth_required, 429 refusal, and Back button', async () => {
    const onBack = jest.fn();
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecuritySettingsScreen onBack={onBack} />,
      );
    });

    const fillValid = async () => {
      await act(async () => {
        tree.root
          .findByProps({ accessibilityLabel: 'Current password' })
          .props.onChangeText('OldStrongPass!1');
        tree.root
          .findByProps({ accessibilityLabel: 'New password' })
          .props.onChangeText(STRONG_PASSWORD);
        tree.root
          .findByProps({ accessibilityLabel: 'Confirm new password' })
          .props.onChangeText(STRONG_PASSWORD);
      });
    };

    mockedPerformPasswordChange.mockResolvedValueOnce({
      kind: 'sso_reauth_required',
    } as Awaited<ReturnType<typeof performPasswordChange>>);
    await fillValid();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Update password' })
        .props.onPress();
    });
    expect(hasText(tree, 'SSO re-authentication')).toBe(true);

    mockedPerformPasswordChange.mockResolvedValueOnce({
      kind: 'refused',
      status: 429,
      code: 'rate_limited',
      message: 'Slow down',
    } as Awaited<ReturnType<typeof performPasswordChange>>);
    await fillValid();
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Update password' })
        .props.onPress();
    });
    expect(hasText(tree, 'Too many attempts. Wait a moment and try again.')).toBe(
      true,
    );

    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Back' }).props.onPress();
    });
    expect(onBack).toHaveBeenCalledTimes(1);

    await act(async () => {
      tree.unmount();
    });
  });

  it('validates ForgotPasswordInSessionFlow inputs and handles send email code error', async () => {
    api.sendForgotPasswordEmailCode.mockRejectedValueOnce(
      new Error('Email service unavailable'),
    );

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecuritySettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Forgot your password?' })
        .props.onPress();
    });

    // Send code failure
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });
    expect(
      hasText(tree, 'Could not reach the server. Check your connection.'),
    ).toBe(true);

    // Send code succeeds
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });

    // Check ack, test empty code
    await act(async () => {
      tree.root.findByProps({ accessibilityRole: 'checkbox' }).props.onPress();
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Reset password' })
        .props.onPress();
    });
    expect(hasText(tree, 'Enter the verification code from your email.')).toBe(
      true,
    );

    // Weak password
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Email verification code' })
        .props.onChangeText('123456');
      tree.root
        .findByProps({ accessibilityLabel: 'New password' })
        .props.onChangeText('weak');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Reset password' })
        .props.onPress();
    });
    expect(hasText(tree, 'Use at least 12 characters')).toBe(true);

    // Mismatch password
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'New password' })
        .props.onChangeText(STRONG_PASSWORD);
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm new password' })
        .props.onChangeText('OtherStrong!99');
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Reset password' })
        .props.onPress();
    });
    expect(hasText(tree, 'New passwords do not match.')).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('clears sensitive inputs immediately on App Lock in both password change and forgot-password flows', async () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecuritySettingsScreen onBack={jest.fn()} />,
      );
    });

    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('OldSecret!1234');
      tree.root
        .findByProps({ accessibilityLabel: 'New password' })
        .props.onChangeText(STRONG_PASSWORD);
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm new password' })
        .props.onChangeText(STRONG_PASSWORD);
    });
    await act(async () => {
      useSecurityStore.setState({ locked: true });
    });

    expect(
      tree.root.findByProps({ accessibilityLabel: 'Current password' }).props
        .value,
    ).toBe('');
    expect(
      tree.root.findByProps({ accessibilityLabel: 'New password' }).props.value,
    ).toBe('');
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Confirm new password' })
        .props.value,
    ).toBe('');

    // Unlock and switch to ForgotPasswordInSessionFlow, enter code, then lock
    await act(async () => {
      useSecurityStore.setState({ locked: false });
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Forgot your password?' })
        .props.onPress();
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Email verification code' })
        .props.onChangeText('123456');
      tree.root
        .findByProps({ accessibilityLabel: 'New password' })
        .props.onChangeText(STRONG_PASSWORD);
    });
    await act(async () => {
      useSecurityStore.setState({ locked: true });
    });

    // Returns to 'send' step on lock
    expect(hasText(tree, 'Send verification code')).toBe(true);
    expect(hasText(tree, 'Email verification code')).toBe(false);

    await act(async () => {
      tree.unmount();
    });
  });

  it('enters scoped recovery lockdown on in_recovery in both password change and forgot-password flows', async () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecuritySettingsScreen onBack={jest.fn()} />,
      );
    });

    mockedPerformPasswordChange.mockResolvedValueOnce({
      kind: 'in_recovery',
    } as Awaited<ReturnType<typeof performPasswordChange>>);
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Current password' })
        .props.onChangeText('OldStrongPass!1');
      tree.root
        .findByProps({ accessibilityLabel: 'New password' })
        .props.onChangeText(STRONG_PASSWORD);
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm new password' })
        .props.onChangeText(STRONG_PASSWORD);
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Update password' })
        .props.onPress();
    });
    expect(enterAccountRecoveryLockdown).toHaveBeenCalledWith(
      'https://chat.example.com',
      null,
      api,
    );

    enterAccountRecoveryLockdown.mockClear();
    mockedPerformForgotReset.mockResolvedValueOnce({
      kind: 'in_recovery',
    } as Awaited<ReturnType<typeof performForgotPasswordReset>>);
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Forgot your password?' })
        .props.onPress();
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Send verification code' })
        .props.onPress();
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Email verification code' })
        .props.onChangeText('778899');
      tree.root
        .findByProps({ accessibilityLabel: 'New password' })
        .props.onChangeText(STRONG_PASSWORD);
      tree.root
        .findByProps({ accessibilityLabel: 'Confirm new password' })
        .props.onChangeText(STRONG_PASSWORD);
      tree.root.findByProps({ accessibilityRole: 'checkbox' }).props.onPress();
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Reset password' })
        .props.onPress();
    });
    expect(enterAccountRecoveryLockdown).toHaveBeenCalledWith(
      'https://chat.example.com',
      null,
      api,
    );

    await act(async () => {
      tree.unmount();
    });
  });
});
