/**
 * Component tests for AccountRecoveryModeScreen:
 * - Renders containment heading and compromised-device reminder
 * - Valid portalUrl: Open Recovery Portal (success & Linking.openURL rejection),
 *   selectable URL, Copy portal link (success with Copied feedback & error)
 * - portalUrl: null fallback guidance without crashing
 * - Secondary button: "Log out" when hasActiveSession: true, "Back to Sign In" when false
 */
import React from 'react';
import { Linking } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

jest.mock('../ConcordCrypto', () => ({
  copyToClipboard: jest.fn(async () => undefined),
}));

import { copyToClipboard } from '../ConcordCrypto';
import { AccountRecoveryModeScreen } from '../ui/AccountRecoveryModeScreen';

const mockedCopyToClipboard = jest.mocked(copyToClipboard);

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

describe('AccountRecoveryModeScreen', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('renders containment heading, compromised-device reminder, and verified portal actions', async () => {
    const portalUrl = 'https://chat.example.com/recovery/';
    const openSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const onExit = jest.fn(async () => undefined);

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountRecoveryModeScreen
          hasActiveSession
          portalUrl={portalUrl}
          onExit={onExit}
        />,
      );
    });

    expect(hasText(tree, 'Containment active')).toBe(true);
    expect(hasText(tree, 'Account in Recovery Mode')).toBe(true);
    expect(hasText(tree, 'Check your device before continuing')).toBe(true);
    expect(hasText(tree, 'compromised or infected with malware')).toBe(true);

    const urlNode = tree.root.findByProps({
      accessibilityLabel: `Recovery portal URL ${portalUrl}`,
    });
    expect(urlNode.props.selectable).toBe(true);
    expect(textContent(urlNode)).toBe(portalUrl);

    const openBtn = tree.root.findByProps({
      accessibilityLabel: 'Open Recovery Portal',
    });
    await act(async () => {
      openBtn.props.onPress();
    });
    expect(openSpy).toHaveBeenCalledWith(portalUrl);

    const copyBtn = tree.root.findByProps({
      accessibilityLabel: 'Copy portal link',
    });
    await act(async () => {
      copyBtn.props.onPress();
    });
    expect(mockedCopyToClipboard).toHaveBeenCalledWith(portalUrl, {
      sensitive: false,
    });
    expect(hasText(tree, 'Copied')).toBe(true);

    // Unmount with active copied timer exercises cleanup branch
    await act(async () => {
      tree.unmount();
    });

    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountRecoveryModeScreen
          hasActiveSession
          portalUrl={portalUrl}
          onExit={onExit}
        />,
      );
    });
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Copy portal link' })
        .props.onPress();
    });
    expect(hasText(tree, 'Copied')).toBe(true);

    // Re-copying clears existing timer; feedback then resets after timeout
    await act(async () => {
      tree.root
        .findByProps({ accessibilityLabel: 'Portal link copied' })
        .props.onPress();
    });
    await act(async () => {
      jest.advanceTimersByTime(2500);
    });
    expect(hasText(tree, 'Copy portal link')).toBe(true);

    const logoutBtn = tree.root.findByProps({ accessibilityLabel: 'Log out' });
    await act(async () => {
      logoutBtn.props.onPress();
    });
    expect(onExit).toHaveBeenCalledTimes(1);

    await act(async () => {
      tree.unmount();
    });
  });

  it('shows friendly errors when Linking.openURL or copyToClipboard rejects', async () => {
    const portalUrl = 'https://chat.example.com/recovery/';
    jest
      .spyOn(Linking, 'openURL')
      .mockRejectedValueOnce(new Error('No browser'));
    mockedCopyToClipboard.mockRejectedValueOnce(new Error('Clipboard failed'));

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountRecoveryModeScreen
          hasActiveSession={false}
          portalUrl={portalUrl}
          onExit={jest.fn()}
        />,
      );
    });

    const openBtn = tree.root.findByProps({
      accessibilityLabel: 'Open Recovery Portal',
    });
    await act(async () => {
      openBtn.props.onPress();
    });
    expect(
      hasText(
        tree,
        'Could not open your browser automatically. Copy the link below and open it in a trusted browser.',
      ),
    ).toBe(true);

    const copyBtn = tree.root.findByProps({
      accessibilityLabel: 'Copy portal link',
    });
    await act(async () => {
      copyBtn.props.onPress();
    });
    expect(
      hasText(tree, 'Could not copy the link. Select and copy the URL below.'),
    ).toBe(true);

    await act(async () => {
      tree.unmount();
    });
  });

  it('renders fallback guidance when portalUrl is null and shows Back to Sign In when signed out', async () => {
    const onExit = jest.fn();

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <AccountRecoveryModeScreen
          hasActiveSession={false}
          portalUrl={null}
          onExit={onExit}
        />,
      );
    });

    expect(hasText(tree, 'Recovery portal link unavailable')).toBe(true);
    expect(hasText(tree, '/recovery/')).toBe(true);
    expect(hasText(tree, 'Open Recovery Portal')).toBe(false);

    const backBtn = tree.root.findByProps({
      accessibilityLabel: 'Back to Sign In',
    });
    await act(async () => {
      backBtn.props.onPress();
    });
    expect(onExit).toHaveBeenCalledTimes(1);

    await act(async () => {
      tree.unmount();
    });
  });
});
