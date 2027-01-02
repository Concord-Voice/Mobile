/**
 * Clears all portable domain Zustand stores on sign-out or session expiry.
 */
import { dmPreviewCache } from '../services/dmPreviewCache';
import { resetDmServiceState } from '../services/dmService';
import { resetFriendServiceState } from '../services/friendService';
import { clearIdentityImageSourceCache } from '../ui/components/useIdentityImageSource';
import { clearImageBackdropCache } from '../ui/components/useImageBackdrop';
import { useAccountRecoveryStore } from './accountRecoveryStore';
import { useChannelStore } from './channelStore';
import { useChatStore } from './chatStore';
import { useContentReportStore } from './contentReportStore';
import { useDMStore } from './dmStore';
import { useDraftMessageStore } from './draftMessageStore';
import { useFriendStore } from './friendStore';
import { useLinkPreviewStore } from './linkPreviewStore';
import { useMemberStore } from './memberStore';
import { usePermissionStore } from './permissionStore';
import { useProfileStore } from './profileStore';
import { useSavedGifsStore } from './savedGifsStore';
import { useSecurityStore } from './securityStore';
import { useServerStore } from './serverStore';
import { useUIStore } from './uiStore';
import { useUnreadStore } from './unreadStore';

export function resetAllStores(): void {
  resetDmServiceState();
  resetFriendServiceState();
  dmPreviewCache.clear();
  clearIdentityImageSourceCache();
  clearImageBackdropCache();
  useChatStore.getState().reset();
  useContentReportStore.getState().reset();
  useDMStore.getState().reset();
  useFriendStore.getState().reset();
  useServerStore.getState().reset();
  useChannelStore.getState().reset();
  useMemberStore.getState().reset();
  usePermissionStore.getState().reset();
  useUnreadStore.getState().reset();
  useDraftMessageStore.getState().reset();
  useDraftMessageStore.persist.clearStorage();
  useSavedGifsStore.getState().reset();
  useLinkPreviewStore.getState().reset();
  useProfileStore.getState().reset();
  useAccountRecoveryStore.getState().reset();
  useSecurityStore.getState().resetLockState();
  useUIStore.getState().resetSessionState();
}
