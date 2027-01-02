/**
 * Component tests for SecondaryMfaStep:
 * - Default method selection (first non-webauthn method) and switching across factors
 * - Backup email masked selector, Send code, RFC3339 & numeric retry_after countdown
 * - Phone masked destination, text/whatsapp route selector, Send code
 * - WebAuthn capability-gated fallback notice (supported vs unsupported, with/without alternatives)
 * - Submit handling (secondary_mfa_invalid, secondary_mfa_not_ready, custom error, thrown error)
 * - Send code error handling, empty methods fallback, cancel button
 */
import React from 'react';
import { AppState } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('../core/passkey', () => ({
  isPasskeyMfaSupported: jest.fn(() => false),
}));

import { isPasskeyMfaSupported } from '../core/passkey';
import {
  SecondaryMfaStep,
  type SecondaryMfaResult,
} from '../ui/components/SecondaryMfaStep';

const mockedPasskeySupported = jest.mocked(isPasskeyMfaSupported);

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

describe('SecondaryMfaStep', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
    mockedPasskeySupported.mockReturnValue(false);
    jest.clearAllMocks();
    jest
      .spyOn(AppState, 'addEventListener')
      .mockReturnValue({ remove: jest.fn() });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('defaults to first non-webauthn method and switches across backup_email, phone, totp, and webauthn', async () => {
    const onSubmit = jest.fn(async (): Promise<SecondaryMfaResult> => ({ ok: true }));
    const onSendCode = jest.fn(async () => ({
      retry_after: '2027-01-01T00:00:30.000Z',
    }));

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecondaryMfaStep
          challengeId="chal-1"
          methods={['webauthn', 'backup_email', 'phone', 'totp']}
          backupEmails={[
            { id: 'em-1', masked_email: 'a***@example.com' },
            { id: 'em-2', masked_email: 'b***@example.com' },
          ]}
          phoneMfa={{
            masked_destination: '+1 ***-***-0199',
            routes: ['text', 'whatsapp'],
          }}
          onSendCode={onSendCode}
          onSubmit={onSubmit}
        />,
      );
    });

    // Defaults to backup_email (first non-webauthn method)
    expect(hasText(tree, 'a***@example.com')).toBe(true);
    expect(hasText(tree, 'Email verification code')).toBe(true);

    // Switch to phone
    const phoneRadio = tree.root.findByProps({ accessibilityLabel: 'Phone' });
    await act(async () => {
      phoneRadio.props.onPress();
    });
    expect(hasText(tree, 'Destination: +1 ***-***-0199')).toBe(true);
    expect(hasText(tree, 'Phone verification code')).toBe(true);

    // Switch to totp
    const totpRadio = tree.root.findByProps({
      accessibilityLabel: 'Authenticator app',
    });
    await act(async () => {
      totpRadio.props.onPress();
    });
    expect(hasText(tree, '6-digit authenticator code')).toBe(true);

    // Switch to webauthn
    const webauthnRadio = tree.root.findByProps({
      accessibilityLabel: 'Passkey',
    });
    await act(async () => {
      webauthnRadio.props.onPress();
    });
    expect(
      hasText(
        tree,
        'Passkeys are not supported on this device yet. Choose another verification method above',
      ),
    ).toBe(true);

    // Verify button is disabled for unsupported passkey
    const verifyBtn = tree.root.findByProps({ accessibilityLabel: 'Verify' });
    expect(verifyBtn.props.disabled).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('selects a masked backup email, sends code, and enforces RFC3339 retry_after live countdown', async () => {
    const onSendCode = jest.fn(async () => ({
      retry_after: '2027-01-01T00:00:03.000Z',
    }));
    const onSubmit = jest.fn(async (): Promise<SecondaryMfaResult> => ({ ok: true }));

    let appStateHandler: ((state: string) => void) | undefined;
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((_type, handler) => {
        appStateHandler = handler as (state: string) => void;
        return { remove: jest.fn() };
      });

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecondaryMfaStep
          challengeId="chal-email"
          methods={['backup_email']}
          backupEmails={[
            { id: 'em-1', masked_email: 'a***@example.com' },
            { id: 'em-2', masked_email: 'b***@example.com' },
          ]}
          onSendCode={onSendCode}
          onSubmit={onSubmit}
        />,
      );
    });

    const secondEmail = tree.root.findByProps({
      accessibilityLabel: 'Backup email b***@example.com',
    });
    await act(async () => {
      secondEmail.props.onPress();
    });

    const sendBtn = tree.root.findByProps({ accessibilityLabel: 'Send code' });
    await act(async () => {
      sendBtn.props.onPress();
    });

    expect(onSendCode).toHaveBeenCalledWith({
      challenge_id: 'chal-email',
      method: 'backup_email',
      backup_email_id: 'em-2',
    });
    expect(hasText(tree, 'Verification code sent.')).toBe(true);
    expect(hasText(tree, 'Resend code in 3s')).toBe(true);

    const disabledResend = tree.root.findByProps({
      accessibilityLabel: 'Resend code in 3s',
    });
    expect(disabledResend.props.disabled).toBe(true);

    // Advance 1s -> 2s remaining
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(hasText(tree, 'Resend code in 2s')).toBe(true);

    // Simulate AppState returning to active after cooldown expires
    await act(async () => {
      jest.setSystemTime(new Date('2027-01-01T00:00:05.000Z'));
      appStateHandler?.('active');
    });
    expect(hasText(tree, 'Send code')).toBe(true);

    const reenabledSend = tree.root.findByProps({
      accessibilityLabel: 'Send code',
    });
    expect(reenabledSend.props.disabled).toBe(false);

    await act(async () => {
      tree.unmount();
    });
  });

  it('supports numeric retry_after seconds and handles send code failure', async () => {
    const onSendCode = jest
      .fn()
      .mockResolvedValueOnce({ retry_after: '2' })
      .mockRejectedValueOnce(new Error('Rate limit reached'));
    const onSubmit = jest.fn(async (): Promise<SecondaryMfaResult> => ({ ok: true }));

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecondaryMfaStep
          challengeId="chal-num"
          methods={['backup_email']}
          backupEmails={[{ id: 'em-1', masked_email: 'a***@example.com' }]}
          onSendCode={onSendCode}
          onSubmit={onSubmit}
        />,
      );
    });

    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Send code' }).props.onPress();
    });
    expect(hasText(tree, 'Resend code in 2s')).toBe(true);

    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(hasText(tree, 'Send code')).toBe(true);

    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Send code' }).props.onPress();
    });
    expect(
      hasText(tree, 'Could not send a verification code. Please try again.'),
    ).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('handles phone masked destination, whatsapp route selection, and Send code', async () => {
    const onSendCode = jest.fn(async () => ({ retry_after: '0' }));
    const onSubmit = jest.fn(async (): Promise<SecondaryMfaResult> => ({ ok: true }));

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecondaryMfaStep
          challengeId="chal-phone"
          methods={['phone']}
          backupEmails={[]}
          phoneMfa={{
            masked_destination: '+1 ***-***-0142',
            routes: ['text', 'whatsapp'],
          }}
          onSendCode={onSendCode}
          onSubmit={onSubmit}
        />,
      );
    });

    expect(hasText(tree, 'Destination: +1 ***-***-0142')).toBe(true);
    const whatsappBtn = tree.root.findByProps({
      accessibilityLabel: 'Send via WhatsApp',
    });
    await act(async () => {
      whatsappBtn.props.onPress();
    });

    const sendBtn = tree.root.findByProps({ accessibilityLabel: 'Send code' });
    await act(async () => {
      sendBtn.props.onPress();
    });

    expect(onSendCode).toHaveBeenCalledWith({
      challenge_id: 'chal-phone',
      method: 'phone',
      route: 'whatsapp',
    });

    const codeInput = tree.root.findByProps({
      accessibilityLabel: 'Phone verification code',
    });
    await act(async () => {
      codeInput.props.onChangeText('654321');
    });
    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Verify' }).props.onPress();
    });
    expect(onSubmit).toHaveBeenCalledWith({
      secondaryChallengeId: 'chal-phone',
      secondaryMfa: {
        method: 'phone',
        code: '654321',
      },
    });

    await act(async () => {
      tree.unmount();
    });
  });

  it('shows webauthn fallback when passkeys are unsupported and alternative message when supported', async () => {
    const onSubmit = jest.fn(async (): Promise<SecondaryMfaResult> => ({ ok: true }));

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecondaryMfaStep
          challengeId="chal-passkey-only"
          methods={['webauthn']}
          backupEmails={[]}
          onSubmit={onSubmit}
        />,
      );
    });
    expect(
      hasText(
        tree,
        'Passkeys are not supported on this device yet. Complete this action on the web or Desktop app.',
      ),
    ).toBe(true);
    await act(async () => {
      tree.unmount();
    });

    mockedPasskeySupported.mockReturnValue(true);
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecondaryMfaStep
          challengeId="chal-passkey-supported"
          methods={['webauthn']}
          backupEmails={[]}
          onSubmit={onSubmit}
        />,
      );
    });
    expect(
      hasText(tree, 'Passkey verification is available on this device.'),
    ).toBe(true);
    const verifyBtn = tree.root.findByProps({ accessibilityLabel: 'Verify' });
    expect(verifyBtn.props.disabled).toBe(false);
    await act(async () => {
      tree.unmount();
    });
  });

  it('shows empty backup email notice and empty methods notice', async () => {
    const onSubmit = jest.fn(async (): Promise<SecondaryMfaResult> => ({ ok: true }));

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecondaryMfaStep
          challengeId="chal-empty-email"
          methods={['backup_email']}
          backupEmails={[]}
          onSendCode={jest.fn(async () => ({ retry_after: '0' }))}
          onSubmit={onSubmit}
        />,
      );
    });
    expect(
      hasText(tree, 'No backup email address is available for this challenge.'),
    ).toBe(true);
    await act(async () => {
      tree.unmount();
    });

    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecondaryMfaStep
          challengeId="chal-none"
          methods={[]}
          backupEmails={[]}
          onSubmit={onSubmit}
        />,
      );
    });
    expect(
      hasText(
        tree,
        'No secondary verification methods are available for this account.',
      ),
    ).toBe(true);
    await act(async () => {
      tree.unmount();
    });
  });

  it('handles secondary_mfa_invalid, secondary_mfa_not_ready, custom error, thrown error, and cancel', async () => {
    const onCancel = jest.fn();
    const onSubmit = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, code: 'secondary_mfa_invalid' })
      .mockResolvedValueOnce({ ok: false, code: 'secondary_mfa_not_ready' })
      .mockResolvedValueOnce({ ok: false, error: 'Custom server refusal' })
      .mockRejectedValueOnce(new Error('Network dropped'));

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <SecondaryMfaStep
          challengeId="chal-err"
          methods={['totp']}
          backupEmails={[]}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />,
      );
    });

    const input = tree.root.findByProps({
      accessibilityLabel: '6-digit authenticator code',
    });
    await act(async () => {
      input.props.onChangeText('123456');
    });

    const verifyBtn = () => tree.root.findByProps({ accessibilityLabel: 'Verify' });

    await act(async () => {
      verifyBtn().props.onPress();
    });
    expect(
      hasText(
        tree,
        'That verification code was not accepted. Check the code and try again.',
      ),
    ).toBe(true);

    await act(async () => {
      verifyBtn().props.onPress();
    });
    expect(
      hasText(tree, 'Request a verification code first, then enter it below.'),
    ).toBe(true);

    await act(async () => {
      verifyBtn().props.onPress();
    });
    expect(hasText(tree, 'Custom server refusal')).toBe(true);

    await act(async () => {
      verifyBtn().props.onPress();
    });
    expect(
      hasText(tree, 'Verification failed. Please try again.'),
    ).toBe(true);

    const cancelBtn = tree.root.findByProps({
      accessibilityLabel: 'Cancel verification',
    });
    await act(async () => {
      cancelBtn.props.onPress();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);

    await act(async () => {
      tree.unmount();
    });
  });
});
