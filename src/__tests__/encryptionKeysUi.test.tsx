import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { EncryptionKeysScreen } from '../ui/EncryptionKeysScreen';
import { RecoveryReset } from '../ui/AuthScreens';
import { YouTab } from '../ui/YouTab';
import { RequesterDeviceRecoveryAttempt } from '../e2ee/trustedDeviceRecovery';
import { useSession } from '../state/session';
import { wrapKeysWithRecoveryKey } from '../ConcordCrypto';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('../ConcordCrypto', () => ({
  clearAttachments: jest.fn(async () => {}),
  createSessionBindingKey: jest.fn(async () => ({
    keyId: '33333333-3333-4333-8333-333333333333',
    jwkThumbprint: 'A'.repeat(43),
  })),
  deleteAllSessionBindingKeys: jest.fn(async () => {}),
  deleteIdentity: jest.fn(async () => {}),
  deleteSession: jest.fn(async () => {}),
  deleteSessionBindingKey: jest.fn(async () => {}),
  loadSession: jest.fn(async () => null),
  nativeErrorCode: () => null,
  persistIdentityWithPreferences: jest.fn(async () => {}),
  randomId: jest.fn(async () => '44444444-4444-4444-8444-444444444444'),
  releaseAll: jest.fn(async () => {}),
  releaseKey: jest.fn(async () => {}),
  saveSession: jest.fn(async () => {}),
  signSessionRefreshProof: jest.fn(async () => 'a.b.c'),
  generateRecoveryKey: jest.fn(async () => 'ABCDE-FGHIJ'),
  wrapKeysWithRecoveryKey: jest.fn(async () => ({
    wrappedPrivateKeyBase64: 'wpk', // pragma: allowlist secret
    privateKeySaltBase64: 'salt', // pragma: allowlist secret
    wrappedPreferencesKeyBase64: null,
    preferencesKeySaltBase64: null,
  })),
  unwrapKeysWithRecoveryKey: jest.fn(async () => ({
    privateKeyHandle: '66666666-6666-4666-8666-666666666666',
    preferencesKeyHandle: '77777777-7777-4777-8777-777777777777',
    publicKeySpkiBase64: 'spki',
  })),
  sha256Base64: jest.fn(async () => 'A'.repeat(43) + '='),
  generateDeviceRecoveryKeyPair: jest.fn(async () => ({
    privateKeyHandle: '88888888-8888-4888-8888-888888888888',
    publicKeyBase64: 'B' + 'A'.repeat(129) + '==',
    nonceBase64: 'A'.repeat(43) + '=',
  })),
  deriveDeviceRecoverySession: jest.fn(async () => ({
    sessionKeyHandle: '99999999-9999-4999-8999-999999999999',
    transcriptHashBase64: 'A'.repeat(43) + '=',
    fingerprint: 'ABCD 1234 EF56 7890',
  })),
  encryptDeviceRecoveryApproval: jest.fn(async () => 'B' + 'C'.repeat(43)),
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

async function generateAndConfirmRecoveryKey(
  renderer: ReactTestRenderer.ReactTestRenderer,
) {
  await act(async () => {
    findButtonByText(renderer.root, 'Generate recovery key').props.onPress();
  });
  await act(async () => {
    renderer.root.findByProps({ accessibilityRole: 'checkbox' }).props.onPress();
  });
}

function recoveryApi(putRecoveryKey: jest.Mock) {
  return {
    apiOrigin: 'https://chat.example.test',
    putRecoveryKey,
    e2eeRawRequest: jest.fn(async (method: string) => ({
      status: 200,
      ok: true,
      retryAfter: null,
      data: method === 'GET' ? { requests: [] } : {},
    })),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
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
      busy: false,
      error: null,
      notice: null,
    });
  });

  it('renders EncryptionKeysScreen and opens from YouTab', async () => {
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

  it('keeps an unrelated 403 recovery upload unconfirmed and retries the same payload', async () => {
    const putRecoveryKey = jest.fn()
      .mockResolvedValueOnce({ ok: false, status: 403, stepUpRequired: false })
      .mockResolvedValueOnce({ ok: true, status: 200, stepUpRequired: false });
    const api = recoveryApi(putRecoveryKey);
    useSession.setState({ api: api as never });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });

    await generateAndConfirmRecoveryKey(renderer);
    await act(async () => {
      findButtonByText(renderer.root, 'Save recovery key').props.onPress();
    });
    const firstUpload = putRecoveryKey.mock.calls[0][0];
    expect(JSON.stringify(renderer.toJSON())).toContain('Could not confirm that this recovery key was saved.');
    expect(JSON.stringify(renderer.toJSON())).toContain('ABCDE-FGHIJ');

    await act(async () => {
      findButtonByText(renderer.root, 'Save recovery key').props.onPress();
    });
    expect(putRecoveryKey).toHaveBeenCalledTimes(2);
    expect(putRecoveryKey.mock.calls[1][0]).toEqual(firstUpload);
    expect(JSON.stringify(renderer.toJSON())).toContain('Recovery key saved to your account.');
    await act(async () => {
      renderer.unmount();
    });
  });

  it('retains an unconfirmed recovery key after a timeout and retries its exact upload', async () => {
    const putRecoveryKey = jest.fn()
      .mockRejectedValueOnce(new Error('timed out'))
      .mockResolvedValueOnce({ ok: true, status: 200, stepUpRequired: false });
    const api = recoveryApi(putRecoveryKey);
    useSession.setState({ api: api as never });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });

    await generateAndConfirmRecoveryKey(renderer);
    await act(async () => {
      findButtonByText(renderer.root, 'Save recovery key').props.onPress();
    });
    const firstUpload = putRecoveryKey.mock.calls[0][0];
    expect(JSON.stringify(renderer.toJSON())).toContain('Could not confirm that this recovery key was saved.');
    expect(JSON.stringify(renderer.toJSON())).toContain('ABCDE-FGHIJ');

    await act(async () => {
      findButtonByText(renderer.root, 'Save recovery key').props.onPress();
    });
    expect(putRecoveryKey.mock.calls[1][0]).toEqual(firstUpload);
    await act(async () => {
      renderer.unmount();
    });
  });

  it('keeps the recovery key visible until an in-flight save returns its result', async () => {
    const pending = deferred<{ ok: boolean; status: number; stepUpRequired: boolean }>();
    const putRecoveryKey = jest.fn(() => pending.promise);
    useSession.setState({ api: recoveryApi(putRecoveryKey) as never });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });
    await generateAndConfirmRecoveryKey(renderer);
    const cancel = findButtonByText(renderer.root, 'Cancel');
    await act(async () => {
      findButtonByText(renderer.root, 'Save recovery key').props.onPress();
      cancel.props.onPress();
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('ABCDE-FGHIJ');
    expect(findButtonByText(renderer.root, 'Cancel').props.disabled).toBe(true);
    await act(async () => {
      pending.resolve({ ok: true, status: 200, stepUpRequired: false });
      await pending.promise;
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('Recovery key saved to your account.');
    expect(JSON.stringify(renderer.toJSON())).not.toContain('ABCDE-FGHIJ');
    await act(async () => {
      renderer.unmount();
    });
  });

  it('discards a pending recovery key when Cancel is pressed', async () => {
    const putRecoveryKey = jest.fn();
    useSession.setState({ api: recoveryApi(putRecoveryKey) as never });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });

    await generateAndConfirmRecoveryKey(renderer);
    await act(async () => {
      findButtonByText(renderer.root, 'Cancel').props.onPress();
    });
    const json = JSON.stringify(renderer.toJSON());
    expect(json).not.toContain('ABCDE-FGHIJ');
    expect(json).toContain('Generate recovery key');
    expect(putRecoveryKey).not.toHaveBeenCalled();
    await act(async () => {
      renderer.unmount();
    });
  });

  it('discards a prepared recovery key when the signed-in account changes', async () => {
    const putRecoveryKey = jest.fn();
    const api = recoveryApi(putRecoveryKey);
    useSession.setState({ api: api as never });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });

    await generateAndConfirmRecoveryKey(renderer);
    await act(async () => {
      useSession.setState({
        identity: '99999999-9999-4999-8999-999999999999' as never,
        stage: { kind: 'signed_in', userId: '99999999-9999-4999-8999-999999999999' },
      });
    });
    expect(JSON.stringify(renderer.toJSON())).not.toContain('ABCDE-FGHIJ');
    expect(JSON.stringify(renderer.toJSON())).toContain('Generate recovery key');
    await act(async () => {
      renderer.unmount();
    });
  });

  // App Lock clears the key handles, and unlock sets new ones.
  const lockAndUnlock = async () => {
    await act(async () => {
      useSession.setState({ identity: null, preferencesKeyHandle: null });
    });
    await act(async () => {
      useSession.setState({ identity: '99999999-9999-4999-8999-999999999999' as never });
    });
  };

  it.each([
    ['never sent', false, 'Discard your copy of that key and generate a new one.'],
    ['sent without an answer', true, 'may be saved on your account. Keep your copy of every recovery key you sent.'],
  ])('says what happened to a key that was %s when the app locks', async (_name, sent, notice) => {
    useSession.setState({
      api: recoveryApi(jest.fn(() => new Promise(() => {}))) as never,
      stage: { kind: 'signed_in', userId: '22222222-2222-4222-8222-222222222222' },
    });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });
    await generateAndConfirmRecoveryKey(renderer);
    if (sent) {
      await act(async () => {
        findButtonByText(renderer.root, 'Save recovery key').props.onPress();
      });
    }
    await lockAndUnlock();
    expect(JSON.stringify(renderer.toJSON())).not.toContain('ABCDE-FGHIJ');
    expect(JSON.stringify(renderer.toJSON())).toContain(notice);

    // Another account must not see it.
    await act(async () => {
      useSession.setState({
        stage: { kind: 'signed_in', userId: '99999999-9999-4999-8999-999999999999' },
      });
    });
    expect(JSON.stringify(renderer.toJSON())).not.toContain(notice);
    await act(async () => {
      renderer.unmount();
    });
  });

  it.each([
    ['saved', { ok: true, status: 200, stepUpRequired: false }, 'Recovery key saved to your account.'],
    ['refused', { ok: false, status: 403, stepUpRequired: true }, 'The new key will not work.'],
  ])('still shows after an app lock that a key was %s', async (_name, response, result) => {
    useSession.setState({ api: recoveryApi(jest.fn(async () => response)) as never });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });
    await generateAndConfirmRecoveryKey(renderer);
    await act(async () => {
      findButtonByText(renderer.root, 'Save recovery key').props.onPress();
    });
    await lockAndUnlock();
    expect(JSON.stringify(renderer.toJSON())).toContain(result);
    await act(async () => {
      findButtonByText(renderer.root, 'Generate recovery key').props.onPress();
    });
    await lockAndUnlock();
    expect(JSON.stringify(renderer.toJSON())).not.toContain(result);
    await act(async () => {
      renderer.unmount();
    });
  });

  it.each(['Cancel', 'leaving the screen'])('warns after %s that an unconfirmed key may be saved, until a save is confirmed', async how => {
    const putRecoveryKey = jest.fn(async () => ({ ok: false, status: 502, stepUpRequired: false }));
    useSession.setState({ api: recoveryApi(putRecoveryKey) as never });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    const open = () => act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });
    const leave = () => act(async () => {
      renderer.unmount();
    });
    const save = () => act(async () => {
      findButtonByText(renderer.root, 'Save recovery key').props.onPress();
    });
    const warning = 'may be saved on your account';
    await open();
    await generateAndConfirmRecoveryKey(renderer);
    await save();
    if (how === 'Cancel') {
      await act(async () => {
        findButtonByText(renderer.root, 'Cancel').props.onPress();
      });
    } else {
      await leave();
      await open();
    }
    expect(JSON.stringify(renderer.toJSON())).toContain(warning);

    putRecoveryKey.mockResolvedValue({ ok: false, status: 403, stepUpRequired: true });
    await generateAndConfirmRecoveryKey(renderer);
    await save();
    expect(JSON.stringify(renderer.toJSON())).toContain('Keep your original key');
    await leave();
    await open();
    expect(JSON.stringify(renderer.toJSON())).not.toContain(warning);
    await leave();
  });

  it('does not send a canceled key when a Save tap was queued behind Cancel', async () => {
    const putRecoveryKey = jest.fn(async () => ({ ok: true, status: 200, stepUpRequired: false }));
    useSession.setState({ api: recoveryApi(putRecoveryKey) as never });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });
    await generateAndConfirmRecoveryKey(renderer);
    const cancel = findButtonByText(renderer.root, 'Cancel');
    const save = findButtonByText(renderer.root, 'Save recovery key');
    await act(async () => {
      cancel.props.onPress();
      save.props.onPress();
    });
    expect(putRecoveryKey).not.toHaveBeenCalled();
    await act(async () => {
      renderer.unmount();
    });
  });

  it('ignores a late recovery-key generation after its session context changes', async () => {
    const pending = deferred<{
      wrappedPrivateKeyBase64: string;
      privateKeySaltBase64: string;
      wrappedPreferencesKeyBase64: null;
      preferencesKeySaltBase64: null;
    }>();
    (wrapKeysWithRecoveryKey as jest.Mock).mockImplementationOnce(() => pending.promise);
    useSession.setState({ api: recoveryApi(jest.fn()) as never });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });

    await act(async () => {
      findButtonByText(renderer.root, 'Generate recovery key').props.onPress();
    });
    await act(async () => {
      useSession.setState({ api: recoveryApi(jest.fn()) as never });
      pending.resolve({
        wrappedPrivateKeyBase64: 'wpk',
        privateKeySaltBase64: 'salt',
        wrappedPreferencesKeyBase64: null,
        preferencesKeySaltBase64: null,
      });
      await pending.promise;
    });
    expect(JSON.stringify(renderer.toJSON())).not.toContain('ABCDE-FGHIJ');
    expect(JSON.stringify(renderer.toJSON())).toContain('Generate recovery key');
    await act(async () => {
      renderer.unmount();
    });
  });

  it('ignores a late save after its session context changes and blocks duplicate taps', async () => {
    const pending = deferred<{ ok: boolean; status: number; stepUpRequired: boolean }>();
    const putRecoveryKey = jest.fn(() => pending.promise);
    const api = recoveryApi(putRecoveryKey);
    useSession.setState({ api: api as never });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });

    await generateAndConfirmRecoveryKey(renderer);
    const save = findButtonByText(renderer.root, 'Save recovery key');
    await act(async () => {
      save.props.onPress();
      save.props.onPress();
    });
    expect(putRecoveryKey).toHaveBeenCalledTimes(1);
    await act(async () => {
      useSession.setState({
        preferencesKeyHandle: '99999999-9999-4999-8999-999999999999' as never,
      });
      pending.resolve({ ok: true, status: 200, stepUpRequired: false });
      await pending.promise;
    });
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Recovery key saved to your account.');
    expect(JSON.stringify(renderer.toJSON())).toContain('Generate recovery key');
    await act(async () => {
      renderer.unmount();
    });
  });

  it('renders RecoveryReset mode tabs when recovery key and trusted devices exist', async () => {
    const origRecoverWithKey = useSession.getState().completeRecoveryWithKey;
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
    const pwInputs = renderer.root.findAllByProps({ placeholder: '12–128 bytes' });
    await act(async () => {
      inputs[0].props.onChangeText('ABCDE-FGHIJ');
      pwInputs[0].props.onChangeText('New-password-123');
    });
    const submitBtn = findButtonByText(renderer.root, 'Recover and set password');
    await act(async () => {
      submitBtn.props.onPress();
    });
    expect(completeRecoveryWithKey).toHaveBeenCalledWith('ABCDE-FGHIJ', 'New-password-123');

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

    useSession.setState({ completeRecoveryWithKey: origRecoverWithKey });
    await act(async () => {
      renderer.unmount();
    });
  });

  it('offers a new device request after a failed reset, and shows the password rule', async () => {
    const start = jest
      .spyOn(RequesterDeviceRecoveryAttempt.prototype, 'start')
      .mockImplementation(async function (this: RequesterDeviceRecoveryAttempt) {
        (this as unknown as { publish(view: object): void }).publish({
          status: 'complete',
        });
      });
    const take = jest
      .spyOn(RequesterDeviceRecoveryAttempt.prototype, 'takeRecoveredKeyHandle')
      .mockReturnValue('66666666-6666-4666-8666-666666666666' as never);
    const original = useSession.getState().completeRecoveryWithDeviceHandle;
    const complete = jest.fn(async () => {});
    useSession.setState({
      api: {} as never,
      stage: {
        kind: 'recovery_reset',
        recoveryToken: 'rtok',
        hasRecoveryKey: false,
        account: {},
      },
      completeRecoveryWithDeviceHandle: complete,
    });
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <RecoveryReset recoveryToken="rtok" hasTrustedDevices />,
      );
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('three types of characters');
    await act(async () => {
      findButtonByText(renderer.root, 'Request approval').props.onPress();
    });
    const type = (text: string) =>
      act(async () => {
        renderer.root
          .findAllByProps({ placeholder: '12–128 bytes' })[0]
          .props.onChangeText(text);
      });
    const submit = () =>
      findButtonByText(renderer.root, 'Recover and set password');
    await type('long but only lowercase');
    expect(submit().props.disabled).toBe(true);
    await type('New-password-123');
    await act(async () => {
      submit().props.onPress();
    });
    expect(complete).toHaveBeenCalledTimes(1);
    await act(async () => {
      findButtonByText(renderer.root, 'Start new device request').props.onPress();
    });
    expect(start).toHaveBeenCalledTimes(2);
    start.mockRestore();
    take.mockRestore();
    useSession.setState({ completeRecoveryWithDeviceHandle: original });
    await act(async () => {
      renderer.unmount();
    });
  });

  it('exercises RecoveryKeyCard and TrustedDeviceResponderCard interactions', async () => {
    const userId = '22222222-2222-4222-8222-222222222222';
    const fakeApi = {
      apiOrigin: 'https://chat.example.test',
      putRecoveryKey: jest.fn(async () => ({
        ok: true,
        status: 200,
        stepUpRequired: false,
      })),
      e2eeRawRequest: jest.fn(async (method: string): Promise<{ status: number; ok: boolean; retryAfter: string | null; data: unknown }> => {
        if (method === 'GET') {
          return { status: 200, ok: true, retryAfter: null, data: { requests: [] } };
        }
        return { status: 200, ok: true, retryAfter: null, data: {} };
      }),
    };
    useSession.setState({
      api: fakeApi as never,
      stage: { kind: 'signed_in', userId },
    });

    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(<EncryptionKeysScreen onBack={jest.fn()} />);
    });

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
    fakeApi.putRecoveryKey.mockResolvedValueOnce({
      ok: false,
      status: 403,
      stepUpRequired: true,
    });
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

    // Refresh responder list with a pending request -> Review -> confirmMatch -> Approve.
    const pendingReq = {
      request_id: '11111111-1111-4111-8111-111111111111',
      protocol_version: 2,
      server_origin: 'https://chat.example.test',
      account_binding: 'A'.repeat(43) + '=',
      expires_at: Date.now() + 60_000,
      requester_nonce: 'A'.repeat(43) + '=',
      requester_public_key: 'B' + 'A'.repeat(129) + '==',
      recovery_token_jti_hash: 'A'.repeat(43) + '=',
      status: 'pending',
    };
    fakeApi.e2eeRawRequest.mockResolvedValueOnce({
      status: 200,
      ok: true,
      retryAfter: null,
      data: { requests: [pendingReq] },
    });
    await act(async () => {
      findButtonByText(renderer.root, 'Refresh requests').props.onPress();
    });
    await act(async () => {
      findButtonByText(renderer.root, 'Review').props.onPress();
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('ABCD 1234 EF56 7890');
    const fpCheck = renderer.root
      .findAllByProps({ accessibilityRole: 'checkbox' })
      .find(el => typeof el.props.onPress === 'function');
    if (!fpCheck) throw new Error('Fingerprint checkbox not found');
    await act(async () => {
      fpCheck.props.onPress();
    });
    await act(async () => {
      findButtonByText(renderer.root, 'Approve').props.onPress();
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('Recovery approval sent');

    // Also test direct Reject on an already-offered request row.
    const offeredReq = {
      ...pendingReq,
      status: 'offered',
      responder_public_key: 'B' + 'A'.repeat(129) + '==',
      responder_nonce: 'A'.repeat(43) + '=',
      transcript_hash: 'A'.repeat(43) + '=',
    };
    fakeApi.e2eeRawRequest.mockResolvedValueOnce({
      status: 200,
      ok: true,
      retryAfter: null,
      data: { requests: [offeredReq] },
    });
    await act(async () => {
      findButtonByText(renderer.root, 'Refresh requests').props.onPress();
    });
    await act(async () => {
      findButtonByText(renderer.root, 'Reject').props.onPress();
    });
    expect(JSON.stringify(renderer.toJSON())).toContain('Recovery request rejected.');

    await act(async () => {
      renderer.unmount();
    });
  });
});
