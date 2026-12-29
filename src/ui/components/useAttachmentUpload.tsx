/**
 * Shared attachment pick → encrypt → chunked upload hook and progress bar
 * used by both DM Chat and server ChannelChatScreen.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { pickAttachment } from '../../ConcordCrypto';
import type { ConcordApi } from '../../core/ConcordApi';
import { UploadAbortedError } from '../../e2ee/attachmentUploadSession';
import {
  type AttachmentScope,
  uploadPickedAttachment,
} from '../../services/attachmentUploadService';
import { describeError } from '../../state/session';
import { bodyFontStyle, useTheme } from '../theme';

export interface UploadProgressState {
  name: string;
  committed: number;
  total: number;
}

export function UploadProgressBar({
  progress,
  onCancel,
}: Readonly<{
  progress: UploadProgressState | null;
  onCancel: () => void;
}>) {
  const theme = useTheme();
  if (!progress) return null;
  const count =
    progress.total > 0 ? ` (${progress.committed}/${progress.total})` : '';
  return (
    <View
      style={[
        styles.bar,
        { backgroundColor: theme.bgTertiary, borderTopColor: theme.border },
      ]}
    >
      <Text
        numberOfLines={1}
        style={[bodyFontStyle(13), styles.label, { color: theme.text }]}
      >
        Uploading {progress.name}
        {count}…
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel upload"
        onPress={onCancel}
      >
        <Text style={[bodyFontStyle(13, true), { color: theme.danger }]}>
          Cancel
        </Text>
      </Pressable>
    </View>
  );
}

export function useAttachmentUpload({
  api,
  scope,
  locked,
  onUploaded,
  onError,
}: Readonly<{
  api: ConcordApi | null;
  scope: AttachmentScope;
  locked: boolean;
  onUploaded: (fileId: string) => Promise<void>;
  onError: (message: string) => void;
}>) {
  const [progress, setProgress] = useState<UploadProgressState | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const scopeKey = `${scope.kind}:${scope.id}`;

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (mountedRef.current) {
      setProgress(null);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  useEffect(() => {
    cancel();
  }, [scopeKey, locked, cancel]);

  const runPicker = useCallback(
    async (mode: 'media' | 'file') => {
      if (!api || abortRef.current) return;
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const picked = await pickAttachment(mode);
        if (!picked || controller.signal.aborted || !mountedRef.current) {
          return;
        }
        setProgress({ name: picked.name, committed: 0, total: 0 });
        const uploaded = await uploadPickedAttachment(
          api,
          scope,
          picked,
          controller.signal,
          (committed, total) => {
            if (mountedRef.current && abortRef.current === controller) {
              setProgress({ name: picked.name, committed, total });
            }
          },
        );
        if (!controller.signal.aborted && mountedRef.current) {
          await onUploaded(uploaded.file_id);
        }
      } catch (err) {
        if (err instanceof UploadAbortedError || controller.signal.aborted) {
          return;
        }
        if (mountedRef.current) {
          onError(describeError(err));
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          if (mountedRef.current) {
            setProgress(null);
          }
        }
      }
    },
    [api, scope, onUploaded, onError],
  );

  const openPicker = useCallback(() => {
    if (!api || abortRef.current) return;
    Alert.alert('Attach file', 'Choose what to send.', [
      {
        text: 'Photo or video',
        onPress: () => {
          runPicker('media').catch(() => {});
        },
      },
      {
        text: 'File',
        onPress: () => {
          runPicker('file').catch(() => {});
        },
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }, [api, runPicker]);

  return {
    uploading: progress !== null,
    progress,
    openPicker,
    runPicker,
    cancel,
  };
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  label: { flex: 1 },
});
