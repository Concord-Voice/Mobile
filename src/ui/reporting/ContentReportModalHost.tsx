/**
 * Root modal host mounted inside `Home.tsx` so context sheets can unmount
 * cleanly while the report modal and initiation-time snapshot remain active (#243).
 * Immediately closes and clears decrypted snapshots on App Lock or unmount.
 */
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useSession } from '../../state/session';
import { useContentReportStore } from '../../stores/contentReportStore';
import { useSecurityStore } from '../../stores/securityStore';
import { ContentReportModal } from './ContentReportModal';

export function ContentReportModalHost() {
  const api = useSession(s => s.api);
  const stage = useSession(s => s.stage);
  const locked = useSecurityStore(s => s.locked);
  const isOpen = useContentReportStore(s => s.isOpen);
  const target = useContentReportStore(s => s.target);
  const snapshotStatus = useContentReportStore(s => s.snapshotStatus);
  const snapshots = useContentReportStore(s => s.snapshots);
  const skippedCount = useContentReportStore(s => s.skippedCount);
  const preselectedIds = useContentReportStore(s => s.preselectedIds);
  const initialMessageMissing = useContentReportStore(s => s.initialMessageMissing);
  const snapshotError = useContentReportStore(s => s.snapshotError);
  const clearSnapshot = useContentReportStore(s => s.clearSnapshot);
  const closeReport = useContentReportStore(s => s.closeReport);

  useEffect(() => {
    if (locked && isOpen) {
      useContentReportStore.getState().closeReport();
    }
  }, [locked, isOpen]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextState => {
      if (nextState !== 'active' && useContentReportStore.getState().isOpen) {
        useContentReportStore.getState().closeReport();
      }
    });
    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    return () => {
      useContentReportStore.getState().closeReport();
    };
  }, []);

  if (!isOpen || locked) return null;

  const reporterId = stage.kind === 'signed_in' ? stage.userId : null;
  const sessionKey = target
    ? `${target.contextType}:${target.contextId}:${target.initialMessageId ?? ''}`
    : 'closed';

  return (
    <ContentReportModal
      key={sessionKey}
      visible={isOpen}
      api={api}
      reporterId={reporterId}
      target={target}
      snapshotStatus={snapshotStatus}
      snapshots={snapshots}
      skippedCount={skippedCount}
      preselectedIds={preselectedIds}
      initialMessageMissing={initialMessageMissing}
      snapshotError={snapshotError}
      onClearSnapshot={clearSnapshot}
      onClose={closeReport}
    />
  );
}
