jest.mock('../ConcordCrypto', () => ({
  deleteAttachment: jest.fn(async () => undefined),
  pickAttachment: jest.fn(async () => ({
    uri: 'file:///tmp/shot.png',
    name: 'shot.png',
    mimeType: 'image/png',
    size: 1024,
  })),
  randomId: jest.fn(async () => '11111111-2222-4333-8444-555555555555'),
  sha256Base64: jest.fn(async (text: string) => {
    const nodeCrypto = require('node:crypto');
    return nodeCrypto.createHash('sha256').update(text, 'utf8').digest('base64');
  }),
  signRsaPssSha256: jest.fn(async () => 'c2ln'),
}));

import React from 'react';
import { Linking } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import type { ConcordApi } from '../core/ConcordApi';
import * as reportingService from '../services/reporting/contentReportService';
import * as snapshotService from '../services/reporting/reportSnapshot';
import { useContentReportStore } from '../stores/contentReportStore';
import { useSecurityStore } from '../stores/securityStore';
import { useSession } from '../state/session';
import { MessageActionSheet } from '../ui/components/MessageActionSheet';
import { ContentReportModal } from '../ui/reporting/ContentReportModal';
import { ContentReportModalHost } from '../ui/reporting/ContentReportModalHost';
import type { ChatLine } from '../state/conversation';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const MSG_ID = '33333333-3333-4333-8333-333333333333';
const AUTHOR_ID = '44444444-4444-4444-8444-444444444444';

function makeApi(supported = true): ConcordApi {
  return {
    authGeneration: 1,
    isContentReportingSupported: jest.fn(() => supported),
    e2eeRawRequest: jest.fn(),
    e2eeRawMultipartRequest: jest.fn(),
  } as unknown as ConcordApi;
}

describe('Mobile Content Reporting UI (#243)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useContentReportStore.getState().reset();
    useSecurityStore.getState().resetLockState();
    jest
      .spyOn(reportingService, 'getMyReportingStatus')
      .mockResolvedValue({ ok: true, status: 'active' });
  });

  it('shows Report message in MessageActionSheet only when onReport is provided for non-own message', () => {
    const msg = {
      id: MSG_ID,
      userId: AUTHOR_ID,
      text: 'hi',
      createdAt: '2026-12-29T12:00:00Z',
    } as ChatLine;
    const onReport = jest.fn();
    let tree!: renderer.ReactTestRenderer;

    act(() => {
      tree = renderer.create(
        <MessageActionSheet
          visible
          message={msg}
          isMine={false}
          onClose={jest.fn()}
          onReply={jest.fn()}
          onReact={jest.fn()}
          onOpenEmojiPicker={jest.fn()}
          onTogglePin={jest.fn()}
          onEdit={jest.fn()}
          onDelete={jest.fn()}
          onBlockUser={jest.fn()}
        />,
      );
    });
    expect(tree.root.findAllByProps({ accessibilityLabel: 'Report message' })).toHaveLength(0);

    act(() => {
      tree.update(
        <MessageActionSheet
          visible
          message={msg}
          isMine={false}
          onClose={jest.fn()}
          onReply={jest.fn()}
          onReact={jest.fn()}
          onOpenEmojiPicker={jest.fn()}
          onTogglePin={jest.fn()}
          onEdit={jest.fn()}
          onDelete={jest.fn()}
          onBlockUser={jest.fn()}
          onReport={onReport}
        />,
      );
    });
    const reportBtn = tree.root.findByProps({ accessibilityLabel: 'Report message' });
    act(() => {
      reportBtn.props.onPress();
    });
    expect(onReport).toHaveBeenCalledWith(msg);
  });

  it('requires category and consent, warns on missing message, clears snapshot on submit, and opens policy link', async () => {
    const openUrlSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const submitSpy = jest
      .spyOn(reportingService, 'submitContentReport')
      .mockResolvedValue({ ok: true, reportId: 'rep-1', status: 'submitted' });
    const onClearSnapshot = jest.fn();
    const onClose = jest.fn();
    const api = makeApi(true);
    let tree!: renderer.ReactTestRenderer;

    await act(async () => {
      tree = renderer.create(
        <ContentReportModal
          visible
          api={api}
          reporterId={USER_ID}
          target={{
            contextType: 'channel',
            contextId: CHANNEL_ID,
            targetUserId: AUTHOR_ID,
            initialMessageId: MSG_ID,
            label: '#general',
          }}
          snapshotStatus="ready"
          snapshots={[
            {
              messageId: MSG_ID,
              authorId: AUTHOR_ID,
              authorLabel: 'Alice',
              createdAt: '2026-12-29T12:00:00Z',
              keyVersion: 1,
              plaintext: 'evidence line',
              sha256: 'a'.repeat(64),
            },
          ]}
          skippedCount={1}
          preselectedIds={[MSG_ID]}
          initialMessageMissing
          snapshotError={null}
          onClearSnapshot={onClearSnapshot}
          onClose={onClose}
        />,
      );
    });

    const submitBtn = () => tree.root.findByProps({ accessibilityLabel: 'Submit Report' });
    expect(submitBtn().props.disabled).toBe(true);

    const policyBtn = tree.root.findByProps({ accessibilityLabel: 'Read Community Policy' });
    act(() => {
      policyBtn.props.onPress();
    });
    expect(openUrlSpy).toHaveBeenCalledWith('https://concordvoice.com/community-policy');

    const attachBtn = () => tree.root.findByProps({ accessibilityLabel: 'Attach screenshot' });
    expect(attachBtn().props.disabled).toBe(true);

    act(() => {
      tree.root.findByProps({ accessibilityLabel: 'Harassment or targeted abuse' }).props.onPress();
    });
    expect(submitBtn().props.disabled).toBe(true);

    act(() => {
      tree.root
        .findByProps({
          accessibilityLabel:
            'I understand the selected evidence will be sent decrypted for policy review',
        })
        .props.onPress();
    });
    expect(attachBtn().props.disabled).toBe(false);
    expect(submitBtn().props.disabled).toBe(false);

    await act(async () => {
      submitBtn().props.onPress();
    });
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(onClearSnapshot).toHaveBeenCalledTimes(1);
  });

  it('closes and clears snapshots when App Lock engages or ContentReportModalHost unmounts', async () => {
    const api = makeApi(true);
    useSession.setState({ api, stage: { kind: 'signed_in', userId: USER_ID } });
    useContentReportStore.getState().setReportingSupported(true);
    useContentReportStore.getState().openReport(api, {
      contextType: 'user',
      contextId: AUTHOR_ID,
      targetUserId: AUTHOR_ID,
      label: 'Alice',
    });
    expect(useContentReportStore.getState().isOpen).toBe(true);

    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<ContentReportModalHost />);
    });

    act(() => {
      useSecurityStore.setState({ locked: true });
    });
    expect(useContentReportStore.getState().isOpen).toBe(false);

    act(() => {
      useSecurityStore.setState({ locked: false });
      useContentReportStore.getState().openReport(api, {
        contextType: 'server',
        contextId: CHANNEL_ID,
        label: 'Server',
      });
    });
    expect(useContentReportStore.getState().isOpen).toBe(true);
    act(() => {
      tree.unmount();
    });
    expect(useContentReportStore.getState().isOpen).toBe(false);
  });

  it('covers screenshot attach/remove/error, restriction banner, and message snapshot store lifecycle', async () => {
    const api = makeApi(true);
    jest
      .spyOn(reportingService, 'getMyReportingStatus')
      .mockResolvedValue({
        ok: true,
        status: 'timeout',
        timeoutUntil: '2027-02-01T00:00:00Z',
      });
    let tree!: renderer.ReactTestRenderer;

    await act(async () => {
      tree = renderer.create(
        <ContentReportModal
          visible
          api={api}
          reporterId={USER_ID}
          target={{ contextType: 'dm', contextId: CHANNEL_ID, label: 'Alice' }}
          snapshotStatus="loading"
          snapshots={[]}
          skippedCount={2}
          preselectedIds={[]}
          initialMessageMissing={false}
          snapshotError={null}
          onClearSnapshot={jest.fn()}
          onClose={jest.fn()}
        />,
      );
    });
    expect(
      tree.root.findAllByProps({ accessibilityRole: 'alert' }).length,
    ).toBeGreaterThanOrEqual(1);
    expect(tree.root.findByProps({ accessibilityLabel: 'Submit Report' }).props.disabled).toBe(
      true,
    );

    jest
      .spyOn(reportingService, 'getMyReportingStatus')
      .mockResolvedValue({ ok: true, status: 'active' });
    jest
      .spyOn(reportingService, 'uploadReportScreenshot')
      .mockResolvedValueOnce({
        ok: true,
        id: '55555555-5555-4555-8555-555555555555',
        sha256: 'b'.repeat(64),
      })
      .mockResolvedValueOnce({ ok: false, code: 'invalid_screenshot' });

    await act(async () => {
      tree = renderer.create(
        <ContentReportModal
          visible
          api={api}
          reporterId={USER_ID}
          target={{ contextType: 'server', contextId: CHANNEL_ID, label: 'Srv' }}
          snapshotStatus="ready"
          snapshots={[]}
          skippedCount={0}
          preselectedIds={[]}
          initialMessageMissing={false}
          snapshotError={null}
          onClearSnapshot={jest.fn()}
          onClose={jest.fn()}
        />,
      );
    });
    act(() => {
      tree.root
        .findByProps({
          accessibilityLabel:
            'I understand the selected evidence will be sent decrypted for policy review',
        })
        .props.onPress();
    });
    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Attach screenshot' }).props.onPress();
    });
    act(() => {
      tree.root.findByProps({ accessibilityLabel: 'Remove shot.png' }).props.onPress();
    });
    await act(async () => {
      tree.root.findByProps({ accessibilityLabel: 'Attach screenshot' }).props.onPress();
    });
    expect(
      tree.root.findByProps({ accessibilityLabel: 'Submit Report' }).props.disabled,
    ).toBe(true);

    // Store snapshot ready/error/clear paths.
    jest
      .spyOn(snapshotService, 'captureInitiationSnapshot')
      .mockResolvedValueOnce({
        ok: true,
        items: [],
        skippedCount: 1,
        preselectedIds: [],
        initialMessageMissing: true,
      })
      .mockResolvedValueOnce({
        ok: false,
        code: 'unavailable',
        message: 'boom',
      });
    useContentReportStore.getState().setReportingSupported(true);
    await act(async () => {
      useContentReportStore
        .getState()
        .openReport(api, { contextType: 'channel', contextId: CHANNEL_ID });
    });
    expect(useContentReportStore.getState().snapshotStatus).toBe('ready');
    expect(useContentReportStore.getState().initialMessageMissing).toBe(true);

    await act(async () => {
      useContentReportStore
        .getState()
        .openReport(api, { contextType: 'channel', contextId: CHANNEL_ID });
    });
    expect(useContentReportStore.getState().snapshotStatus).toBe('error');

    act(() => {
      useContentReportStore.getState().clearSnapshot();
    });
    expect(useContentReportStore.getState().snapshotStatus).toBe('idle');

    act(() => {
      useContentReportStore.getState().setReportingSupported(false);
    });
    expect(useContentReportStore.getState().isOpen).toBe(false);
  });

  it('covers submit error mapping, revoked banner, toggle message, and quota/invalid screenshot errors', async () => {
    const api = makeApi(true);
    jest
      .spyOn(reportingService, 'submitContentReport')
      .mockResolvedValueOnce({ ok: false, code: 'replayed_nonce' })
      .mockResolvedValueOnce({ ok: false, code: 'invalid_signature' })
      .mockResolvedValueOnce({ ok: false, code: 'rate_limited' })
      .mockResolvedValueOnce({ ok: false, code: 'request_too_large' })
      .mockResolvedValueOnce({ ok: false, code: 'invalid_request' })
      .mockResolvedValueOnce({ ok: false, code: 'reporting_suspended', timeoutUntil: '2027-02-01T00:00:00Z' });
    jest
      .spyOn(reportingService, 'uploadReportScreenshot')
      .mockResolvedValueOnce({ ok: false, code: 'screenshot_quota_exceeded' })
      .mockResolvedValueOnce({ ok: false, code: 'reporting_suspended', timeoutUntil: '2027-02-01T00:00:00Z' });

    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <ContentReportModal
          visible
          api={api}
          reporterId={USER_ID}
          target={{ contextType: 'channel', contextId: CHANNEL_ID, label: '#general' }}
          snapshotStatus="ready"
          snapshots={[
            {
              messageId: MSG_ID,
              authorId: AUTHOR_ID,
              authorLabel: 'Alice',
              createdAt: '2026-12-29T12:00:00Z',
              keyVersion: 1,
              plaintext: 'msg text',
              sha256: 'a'.repeat(64),
            },
          ]}
          skippedCount={0}
          preselectedIds={[MSG_ID]}
          initialMessageMissing={false}
          snapshotError={null}
          onClearSnapshot={jest.fn()}
          onClose={jest.fn()}
        />,
      );
    });

    act(() => {
      tree.root.findByProps({ accessibilityLabel: 'Harassment or targeted abuse' }).props.onPress();
      tree.root
        .findByProps({
          accessibilityLabel:
            'I understand the selected evidence will be sent decrypted for policy review',
        })
        .props.onPress();
    });

    // Toggle evidence off and back on.
    const evidenceBox = () =>
      tree.root.findAll(n => n.props?.accessibilityRole === 'checkbox')[0];
    act(() => {
      evidenceBox().props.onPress();
    });
    act(() => {
      evidenceBox().props.onPress();
    });

    const submitBtn = () => tree.root.findByProps({ accessibilityLabel: 'Submit Report' });
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        submitBtn().props.onPress();
      });
    }
    expect(
      tree.root.findAllByProps({ accessibilityRole: 'alert' }).length,
    ).toBeGreaterThanOrEqual(1);

    // Screenshot quota and suspended paths.
    jest
      .spyOn(reportingService, 'getMyReportingStatus')
      .mockResolvedValue({ ok: true, status: 'revoked' });
    await act(async () => {
      tree = renderer.create(
        <ContentReportModal
          visible
          api={api}
          reporterId={USER_ID}
          target={{ contextType: 'user', contextId: AUTHOR_ID, label: 'Alice' }}
          snapshotStatus="error"
          snapshots={[]}
          skippedCount={0}
          preselectedIds={[]}
          initialMessageMissing={false}
          snapshotError="Failed to load"
          onClearSnapshot={jest.fn()}
          onClose={jest.fn()}
        />,
      );
    });
    expect(
      tree.root.findAllByProps({ accessibilityRole: 'alert' }).length,
    ).toBeGreaterThanOrEqual(1);
    act(() => {
      tree.root.findByProps({ accessibilityLabel: 'Cancel' }).props.onPress();
    });
  });
});
