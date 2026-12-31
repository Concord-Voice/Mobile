/**
 * Shared attachment pick → encrypt → chunked upload hook and progress bar
 * used by both DM Chat and server ChannelChatScreen.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { pickAttachment } from '../../ConcordCrypto';
import type { Attachment, ConcordApi } from '../../core/ConcordApi';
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

async function performPickedUpload(params: {
  api: ConcordApi;
  scope: AttachmentScope;
  mode: 'media' | 'file';
  controller: AbortController;
  isCurrent: () => boolean;
  onProgress: (next: UploadProgressState) => void;
  onUploaded: (attachment: Attachment) => Promise<void>;
}): Promise<void> {
  const picked = await pickAttachment(params.mode);
  if (!picked || params.controller.signal.aborted || !params.isCurrent()) {
    return;
  }
  params.onProgress({ name: picked.name, committed: 0, total: 0 });
  const uploaded = await uploadPickedAttachment(
    params.api,
    params.scope,
    picked,
    params.controller.signal,
    (committed, total) => {
      if (params.isCurrent()) {
        params.onProgress({ name: picked.name, committed, total });
      }
    },
  );
  if (!params.controller.signal.aborted && params.isCurrent()) {
    await params.onUploaded({
      id: uploaded.file_id,
      fileType: uploaded.file_type,
      fileSize: uploaded.file_size,
      mimeType: picked.mimeType,
    });
  }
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
  onUploaded: (attachment: Attachment) => Promise<void>;
  onError: (message: string) => void;
}>) {
  const [progress, setProgress] = useState<UploadProgressState | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const onUploadedRef = useRef(onUploaded);
  const onErrorRef = useRef(onError);
  const scopeKey = `${scope.kind}:${scope.id}`;

  onUploadedRef.current = onUploaded;
  onErrorRef.current = onError;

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
      if (!api || locked || abortRef.current) return;
      const controller = new AbortController();
      abortRef.current = controller;
      const isCurrent = () =>
        mountedRef.current && abortRef.current === controller;
      try {
        await performPickedUpload({
          api,
          scope,
          mode,
          controller,
          isCurrent,
          onProgress: setProgress,
          onUploaded: attachment => onUploadedRef.current(attachment),
        });
      } catch (err) {
        if (err instanceof UploadAbortedError || controller.signal.aborted) {
          return;
        }
        if (mountedRef.current) {
          onErrorRef.current(describeError(err));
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
    [api, locked, scope],
  );

  const openPicker = useCallback(() => {
    if (!api || locked || abortRef.current) return;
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
  }, [api, locked, runPicker]);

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
