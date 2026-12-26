import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { EncryptionKeysScreen } from '../ui/EncryptionKeysScreen';
import { RecoveryReset } from '../ui/AuthScreens';
import { YouTab } from '../ui/YouTab';
import { useSession } from '../state/session';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('../ConcordCrypto', () => ({
  clearAttachments: jest.fn(async () => {}),
  createIdentityWithPreferences: jest.fn(async () => ({
    privateKeyHandle: '11111111-1111-4111-8111-111111111111',
    preferencesKeyHandle: '22222222-2222-4222-8222-222222222222',
    publicKeySpkiBase64: 'spki',
    wrappedPrivateKeyBase64: 'wpk',
    keyDerivationSalt: 'salt',
    keyDerivationAlg: 'argon2id',
  })),
  createSessionBindingKey: jest.fn(async () => ({
    keyId: '33333333-3333-4333-8333-333333333333',
    jwkThumbprint: 'A'.repeat(43),
  })),
  deleteAllSessionBindingKeys: jest.fn(async () => {}),
  deleteIdentity: jest.fn(async () => {}),
  deleteSession: jest.fn(async () => {}),
  deleteSessionBindingKey: jest.fn(async () => {}),
  loadIdentityWithPreferences: jest.fn(async () => ({
    privateKeyHandle: '11111111-1111-4111-8111-111111111111',
    preferencesKeyHandle: '22222222-2222-4222-8222-222222222222',
    publicKeySpkiBase64: 'spki',
  })),
  loadSession: jest.fn(async () => null),
  nativeErrorCode: () => null,
  persistIdentityWithPreferences: jest.fn(async () => {}),
  randomId: jest.fn(async () => '44444444-4444-4444-8444-444444444444'),
  releaseAll: jest.fn(async () => {}),
  releaseKey: jest.fn(async () => {}),
  rewrapIdentityWithPassword: jest.fn(async () => ({
    publicKeySpkiBase64: 'spki',
    wrappedPrivateKeyBase64: 'wpk',
    keyDerivationSalt: 'salt',
    keyDerivationAlg: 'argon2id',
    preferencesKeyHandle: '55555555-5555-4555-8555-555555555555',
  })),
  saveSession: jest.fn(async () => {}),
  signSessionRefreshProof: jest.fn(async () => 'a.b.c'),
  unlockIdentityWithPreferences: jest.fn(async () => ({
    privateKeyHandle: '11111111-1111-4111-8111-111111111111',
    preferencesKeyHandle: '22222222-2222-4222-8222-222222222222',
    publicKeySpkiBase64: 'spki',
  })),
  generateRecoveryKey: jest.fn(async () => 'ABCDE-FGHIJ'),
  wrapKeysWithRecoveryKey: jest.fn(async () => ({
    wrappedPrivateKeyBase64: 'wpk',
    privateKeySaltBase64: 'salt',
    wrappedPreferencesKeyBase64: null,
    preferencesKeySaltBase64: null,
  })),
}));

function findButtonByText(
  root: ReactTestRenderer.ReactTestInstance,
  label: string,
) {
  const buttons = root.findAllByProps({ accessibilityRole: 'button' });
  const hit = buttons.find(btn =>
    btn.findAll(node =>
      node.children.some(c => typeof c === 'string' && c.includes(label)),
    ).length > 0,
  );
  if (!hit) throw new Error(`Button not found: ${label}`);
  return hit;
}

describe('E2EE UI screens', () => {
  beforeEach(() => {
    useSession.setState({
      stage: {
        kind: 'signed_in',
        userId: '22222222-2222-4222-8222-222222222222',
      },
      identity: '11111111-1111-4111-8111-111111111111' as never,
      preferencesKeyHandle: '22222222-2222-4222-8222-222222222222' as never,
      needsKeyUpgrade: true,
      busy: false,
      error: null,
      notice: null,
    });
  });

  it('renders EncryptionKeysScreen with upgrade banner and opens from YouTab', async () => {
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<YouTab />);
    });
    const keysRow = renderer.root.findByProps({
      accessibilityLabel: 'Encryption Keys',
    });
    expect(keysRow).toBeTruthy();

    await act(async () => {
      keysRow.props.onPress();
    });
    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('Upgrade key format to Argon2id');
    expect(json).toContain('Account Recovery Key');
    expect(json).toContain('Trusted Device Recovery');
    await act(async () => {
      renderer.unmount();
    });
  });

  it('renders EncryptionKeysScreen back button and Recovery Key generation', async () => {
    const onBack = jest.fn();
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <EncryptionKeysScreen onBack={onBack} />,
      );
    });
    const backBtn = renderer.root.findByProps({ accessibilityLabel: 'Back' });
    await act(async () => {
      backBtn.props.onPress();
    });
    expect(onBack).toHaveBeenCalledTimes(1);
    await act(async () => {
      renderer.unmount();
    });
  });

  it('renders RecoveryReset mode tabs when recovery key and trusted devices exist', async () => {
    const completeRecoveryWithKey = jest.fn(async () => {});
    useSession.setState({ completeRecoveryWithKey } as never);
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <RecoveryReset
          recoveryToken="rtok"
          hasRecoveryKey
          hasTrustedDevices
        />,
      );
    });
    const json = JSON.stringify(renderer.toJSON());
    expect(json).toContain('Recovery Key');
    expect(json).toContain('Trusted Device');
    expect(json).toContain('Reset Keys');

    // Fill recovery key + new password and submit.
    const inputs = renderer.root.findAllByProps({ placeholder: 'Paste your Base58 recovery key' });
    const pwInputs = renderer.root.findAllByProps({ placeholder: 'At least 8 characters' });
    await act(async () => {
      inputs[0].props.onChangeText('ABCDE-FGHIJ');
      pwInputs[0].props.onChangeText('new-password-123');
    });
    const submitBtn = findButtonByText(renderer.root, 'Recover and set password');
    await act(async () => {
      submitBtn.props.onPress();
    });
    expect(completeRecoveryWithKey).toHaveBeenCalledWith('ABCDE-FGHIJ', 'new-password-123');

    // Switch to Trusted Device mode.
    const deviceTab = findButtonByText(renderer.root, 'Trusted Device');
    await act(async () => {
      deviceTab.props.onPress();
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('Request approval from trusted device');

    // Switch to Reset Keys mode.
    const resetTab = findButtonByText(renderer.root, 'Reset Keys');
    await act(async () => {
      resetTab.props.onPress();
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('Encrypted history will be reset');

    await act(async () => {
      renderer.unmount();
    });
  });

  it('exercises UpgradeCard, RecoveryKeyCard, and TrustedDeviceResponderCard interactions', async () => {
    const upgradeLegacyKeys = jest.fn(async () => {});
    const userId = '22222222-2222-4222-8222-222222222222';
    const fakeApi = {
      apiOrigin: 'https://chat.example.test',
      putRecoveryKey: jest.fn(async () => ({ ok: true, status: 200 })),
      e2eeRawRequest: jest.fn(async (method: string) => {
        if (method === 'GET') {
          return { status: 200, ok: true, retryAfter: null, data: { requests: [] } };
        }
        return { status: 200, ok: true, retryAfter: null, data: {} };
      }),
    };
    useSession.setState({
      api: fakeApi as never,
      stage: { kind: 'signed_in', userId },
      upgradeLegacyKeys,
      needsKeyUpgrade: true,
    } as never);

    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });

    // Upgrade card submit.
    const pwInput = renderer.root.findByProps({ accessibilityLabel: 'Current password' });
    const mfaInput = renderer.root.findByProps({ accessibilityLabel: 'MFA code (optional)' });
    await act(async () => {
      pwInput.props.onChangeText('my-current-pw');
      mfaInput.props.onChangeText('123456');
    });
    await act(async () => {
      findButtonByText(renderer.root, 'Upgrade to Argon2id').props.onPress();
    });
    expect(upgradeLegacyKeys).toHaveBeenCalledWith('my-current-pw', '123456');

    // Recovery key generate -> confirm -> save (created).
    await act(async () => {
      findButtonByText(renderer.root, 'Generate recovery key').props.onPress();
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('ABCDE-FGHIJ');
    await act(async () => {
      renderer.root.findByProps({ accessibilityRole: 'checkbox' }).props.onPress();
    });
    await act(async () => {
      findButtonByText(renderer.root, 'Save recovery key').props.onPress();
    });
    expect(fakeApi.putRecoveryKey).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(renderer.toJSON())).toContain('Recovery key saved to your account.');

    // Generate again -> save (kept).
    fakeApi.putRecoveryKey.mockResolvedValueOnce({ ok: false, status: 403 });
    await act(async () => {
      findButtonByText(renderer.root, 'Generate recovery key').props.onPress();
    });
    await act(async () => {
      renderer.root.findByProps({ accessibilityRole: 'checkbox' }).props.onPress();
    });
    await act(async () => {
      findButtonByText(renderer.root, 'Save recovery key').props.onPress();
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('already stored on your account');

    // Refresh responder list (error path when invalid response).
    fakeApi.e2eeRawRequest.mockResolvedValueOnce({ status: 500, ok: false, retryAfter: null, data: {} });
    await act(async () => {
      findButtonByText(renderer.root, 'Refresh requests').props.onPress();
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('Could not load pending recovery requests.');

    await act(async () => {
      renderer.unmount();
    });
  });
});
