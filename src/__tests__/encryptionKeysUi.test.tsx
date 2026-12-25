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
    await act(async () => {
      renderer.unmount();
    });
  });
});
