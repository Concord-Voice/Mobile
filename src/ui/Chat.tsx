import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import {
  AccessibilityInfo,
  Alert,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
  type AccessibilityActionEvent,
  type ListViewToken,
} from 'react-native';
import Video from 'react-native-video';
import {
  attachmentImageSize,
  copyToClipboard,
  deleteAttachment,
  nativeErrorCode,
  previewAttachment,
  readAttachmentText,
  saveAttachment,
  shareAttachment,
} from '../ConcordCrypto';
import type {
  Attachment,
  ConcordApi,
  DmSummary,
} from '../core/ConcordApi';
import { getCachedGif, lookupGif } from '../services/gifLookupCache';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { recordUserActivity } from '../security/appLockController';
import { type ChatLine, Conversation, extension } from '../state/conversation';
import { describeError, useSession } from '../state/session';
import { useDraftMessageStore } from '../stores/draftMessageStore';
import { useSecurityStore } from '../stores/securityStore';
import { useUIStore } from '../stores/uiStore';
import { type DMConversation, useDMStore } from '../stores/dmStore';
import { useContentReportStore } from '../stores/contentReportStore';
import type { MentionResolveContext } from '../utils/mentions';
import { describeDeleteRefusal } from '../utils/deleteRefusal';
import { Avatar } from './components/Avatar';
import { EmojiPickerSheet } from './components/EmojiPickerSheet';
import { GifPickerSheet } from './components/GifPickerSheet';
import { Icon } from './components/Icon';
import { LinkPreviewList } from './components/LinkPreviewList';
import { MessageActionSheet } from './components/MessageActionSheet';
import { MessageMarkdown } from './components/MessageMarkdown';
import { PinnedMessagesModal } from './components/PinnedMessagesModal';
import {
  UploadProgressBar,
  useAttachmentUpload,
} from './components/useAttachmentUpload';
import { colors, useTheme } from './theme';
import { ReactionSheet } from './ReactionSheet';

const GROUP_WINDOW_MS = 5 * 60 * 1000;
const TYPING_THROTTLE_MS = 3_000;
const EMPTY_LINES: ChatLine[] = [];

function formatModeBarLabel(
  editTarget: ChatLine | null,
  replyTarget: ChatLine | null,
  me: string,
  fallbackTitle: string,
): string {
  if (editTarget) return 'Editing message';
  if (!replyTarget) return '';
  const author = replyTarget.userId === me ? 'You' : replyTarget.sender || fallbackTitle;
  return `Replying to ${author}`;
}

async function dispatchComposerSubmit(
  conversation: Pick<Conversation, 'send'> & {
    editMessage?: Conversation['editMessage'];
  },
  text: string,
  activeEdit: ChatLine | null,
  activeReply: ChatLine | null,
): Promise<void> {
  if (activeEdit) {
    if (!conversation.editMessage) {
      throw new Error('Editing is unavailable right now.');
    }
    await conversation.editMessage(activeEdit.id, text);
    return;
  }
  if (activeReply) {
    await conversation.send(text, { replyToId: activeReply.id });
    return;
  }
  await conversation.send(text);
}

function ChatStatusBanners({
  error,
  dropped,
  loading,
  empty,
  theme,
}: Readonly<{
  error: string | null;
  dropped: boolean;
  loading: boolean;
  empty: boolean;
  theme: ReturnType<typeof useTheme>;
}>) {
  return (
    <>
      {error ? (
        <Text style={[styles.error, { color: theme.danger }]}>{error}</Text>
      ) : null}
      {dropped ? (
        <Text style={[styles.error, { color: theme.danger }]}>
          Disconnected. Go back and reopen the conversation to reconnect.
        </Text>
      ) : null}
      {loading ? (
        <Text style={[styles.note, { color: theme.textMuted }]}>
          Decrypting messages…
        </Text>
      ) : null}
      {empty ? (
        <Text style={[styles.note, { color: theme.textMuted }]}>
          No messages yet. Say hello.
        </Text>
      ) : null}
    </>
  );
}

function ChatComposerBar({
  draft,
  sending,
  loading,
  uploading,
  isEditing,
  bottomPad,
  theme,
  onAttach,
  onOpenEmoji,
  onOpenGif,
  onChangeText,
  onSubmit,
}: Readonly<{
  draft: string;
  sending: boolean;
  loading: boolean;
  uploading: boolean;
  isEditing: boolean;
  bottomPad: number;
  theme: ReturnType<typeof useTheme>;
  onAttach: () => void;
  onOpenEmoji: () => void;
  onOpenGif: () => void;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
}>) {
  return (
    <View
      style={[
        styles.composer,
        {
          backgroundColor: theme.bgSecondary,
          borderTopColor: theme.border,
          paddingBottom: bottomPad,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Attach file"
        disabled={sending || loading || uploading}
        onPress={onAttach}
        style={styles.toolBtn}
      >
        <Icon name="paperclip" size={19} color={theme.textSecondary} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open emoji picker"
        onPress={onOpenEmoji}
        style={styles.toolBtn}
      >
        <Icon name="smile" size={19} color={theme.textSecondary} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open GIF picker"
        disabled={sending || loading}
        onPress={onOpenGif}
        style={styles.toolBtn}
      >
        <Icon name="image-play" size={19} color={theme.accent} />
      </Pressable>
      <TextInput
        accessibilityLabel="Message"
        style={[
          styles.input,
          { color: theme.text, backgroundColor: theme.bgPrimary },
        ]}
        value={draft}
        onChangeText={onChangeText}
        placeholder={isEditing ? 'Edit message' : 'Message'}
        placeholderTextColor={theme.textMuted}
        multiline
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={isEditing ? 'Save edit' : 'Send'}
        disabled={sending || loading || !draft.trim()}
        onPress={onSubmit}
        style={styles.send}
      >
        <Text style={styles.sendText}>{isEditing ? 'Save' : 'Send'}</Text>
      </Pressable>
    </View>
  );
}

function formatTypingBanner(typers: readonly string[]): string {
  if (typers.length === 0) return '';
  if (typers.length === 1) return `${typers[0]} is typing…`;
  if (typers.length === 2) return `${typers[0]} and ${typers[1]} are typing…`;
  return `${typers[0]}, ${typers[1]}, and ${typers.length - 2} more are typing…`;
}

function formatMessageTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function shouldGroupWithPrevious(prev: ChatLine | undefined, curr: ChatLine): boolean {
  if (prev?.userId !== curr.userId) return false;
  if (!prev.createdAt || !curr.createdAt) return false;
  const prevMs = Date.parse(prev.createdAt);
  const currMs = Date.parse(curr.createdAt);
  if (!Number.isFinite(prevMs) || !Number.isFinite(currMs)) return false;
  return currMs - prevMs >= 0 && currMs - prevMs < GROUP_WINDOW_MS;
}

function isEmptyLine(line: ChatLine): boolean {
  return !line.text && !line.gifSlug && !line.attachments?.length;
}

function hasReactions(line: ChatLine): boolean {
  return Boolean(line.reactions?.length || line.reactionsNextCursor);
}

/** Fits a GIF, photo or video inside 240 x 320 points, keeping its shape. */
function fit(width = 0, height = 0) {
  const [w, h] = width > 0 && height > 0 ? [width, height] : [200, 150];
  const scale = Math.min(1, 240 / w, 320 / h);
  return { width: w * scale, height: h * scale };
}

type Source = {
  uri: string;
  headers?: Record<string, string>;
  width?: number;
  height?: number;
};

/**
 * An inline image: a GIF message, a photo or an animated attachment. It fetches once it is
 * on screen (`active`), and not before a tap while it shows a `prompt`. Until then, or if it
 * fails, it shows `label`.
 */
function InlineImage({
  label,
  prompt,
  active,
  open,
  frame,
  onHold,
}: Readonly<{
  label: string;
  prompt: string | null;
  active: boolean;
  open: () => Promise<Source | null>;
  /** A size to hold while loading, so the list does not jump. */
  frame?: { width?: number; height?: number };
  /** Shares or saves it on a long press; GIF messages have none. */
  onHold?: () => void;
}>) {
  const [tapped, setTapped] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  // Why it failed, shown under the label; a tap tries again.
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ width: number; height: number }>();
  const waiting = prompt !== null && !tapped;
  const load = active && !waiting;
  useEffect(() => {
    setSource(null);
    setFailure(null);
    if (!load) return;
    let live = true;
    open().then(
      next => {
        if (!live) return;
        if (next) setSource(next);
        else setFailure(TRY_AGAIN);
      },
      error => {
        if (live) setFailure(openError(error));
      },
    );
    return () => {
      live = false;
    };
  }, [open, load, attempt]);
  if (waiting)
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setTapped(true)}
        {...holdProps(onHold)}
      >
        <Text style={styles.attachment}>{prompt}</Text>
      </Pressable>
    );
  if (failure !== null)
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setAttempt(n => n + 1)}
        {...holdProps(onHold)}
      >
        <Text style={styles.attachment}>{label}</Text>
        <Text style={styles.hint}>{failure}</Text>
      </Pressable>
    );
  if (!source && !frame)
    return (
      <Pressable {...holdProps(onHold)}>
        <Text style={styles.attachment}>{label}</Text>
      </Pressable>
    );
  if (!source)
    return <View style={[styles.gif, fit(frame?.width, frame?.height)]} />;
  const shape = source.width && source.height ? source : loaded;
  const image = (
    <Image
      accessibilityLabel={label}
      source={{ uri: source.uri, headers: source.headers }}
      style={[styles.gif, fit(shape?.width, shape?.height)]}
      onLoad={e => {
        const { width, height } = e.nativeEvent.source ?? {};
        if (width > 0 && height > 0) setLoaded({ width, height });
      }}
      onError={() => setFailure(TRY_AGAIN)}
    />
  );
  if (!onHold) return image;
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="image"
      {...holdProps(onHold)}
    >
      {image}
    </Pressable>
  );
}

/**
 * The tap an animated image waits for, as on desktop: when the user turned automatic GIF
 * loading off, or the phone asks for reduced motion. Null while the setting is unknown.
 */
function gifPrompt(auto: boolean | null, still: boolean): string | null {
  if (auto === false) return 'Tap to load GIF';
  return still ? 'Tap to play GIF' : null;
}

/** A GIF message, through Concord's proxy. */
export function GifView({
  api,
  slug,
  visible,
  auto,
  still,
}: Readonly<{
  api: ConcordApi;
  slug: string;
  visible: boolean;
  auto: boolean | null;
  still: boolean;
}>) {
  // Headers are read after the lookup, so they carry a current access token.
  const open = useCallback(
    () =>
      lookupGif(api, slug).promise.then(gif =>
        gif
          ? api.mediaSource(gif.uri).then(media => ({ ...gif, ...media }))
          : null,
      ),
    [api, slug],
  );
  return (
    <View style={styles.gifWrap}>
      <InlineImage
        label="GIF"
        prompt={gifPrompt(auto, still)}
        active={visible && auto !== null}
        open={open}
        // A GIF seen before keeps its size while it reloads.
        frame={getCachedGif(api, slug)}
      />
      <Text style={styles.gifAttribution}>Powered by KLIPY</Text>
    </View>
  );
}

const MIB = 1024 * 1024;
/** Photos, animated images and videos up to this load on their own (the policy's mobile limit). */
const AUTO_LIMIT = 64 * MIB;
/** The largest file the phone downloads at all, on a tap. */
const OPEN_LIMIT = 256 * MIB;
/** Ciphertext overhead above the plaintext size: a header and 28 bytes per 8 MiB chunk. */
const OVERHEAD = 4096;
/** Android's player buffers, in milliseconds: enough for local reads, not the whole clip. */
const VIDEO_BUFFER = {
  minBufferMs: 2500,
  maxBufferMs: 5000,
  bufferForPlaybackMs: 1000,
  bufferForPlaybackAfterRebufferMs: 1500,
};
/**
 * Photos above this many pixels open from a card instead. ponytail: Android refuses to draw a
 * bitmap over 100 MB, 4 bytes a pixel, and does not shrink a PNG or WebP while decoding it;
 * per-format limits if larger JPEG photos need to show inline.
 */
const MAX_PIXELS = 24_000_000;
/** Text and Markdown files up to this preload into a collapsed preview. */
const TEXT_LIMIT = MIB;
const TEXT_TYPES = new Set(['text/plain', 'text/markdown']);
/** Lines a collapsed text preview shows. */
const PREVIEW_LINES = 9;
/** Characters a collapsed preview hands to layout, and the most an expanded one shows. */
const COLLAPSED_CHARS = 2048;
const EXPANDED_CHARS = 64 * 1024;
/** A narrow guess at characters per line, so a line that wraps counts as several. */
const LINE_CHARS = 25;

export type OpenFile = (a: Attachment, limit: number) => Promise<string>;

const TRY_AGAIN = "Couldn't open. Tap to try again";
const HOLD_HINT = 'Hold to share or save';
const CANT_PREVIEW = "Can't preview this file. Hold to share or save";

/** The long press, and the matching screen-reader action, that share or save an attachment. */
function holdProps(onHold?: () => void) {
  if (!onHold) return {};
  return {
    onLongPress: onHold,
    delayLongPress: 500,
    accessibilityActions: [{ name: 'share', label: 'Share or save' }],
    onAccessibilityAction: (e: AccessibilityActionEvent) => {
      if (e.nativeEvent.actionName === 'share') onHold();
    },
  };
}

/** Asks Android's question: share the file, or save it where the person picks. */
function shareOrSaveMenu(label: string): Promise<'share' | 'save' | null> {
  return new Promise(resolve =>
    Alert.alert(
      label,
      undefined,
      [
        { text: 'Share…', onPress: () => resolve('share') },
        { text: 'Save to phone…', onPress: () => resolve('save') },
      ],
      // No Cancel button: Android would put it in the primary place. Back or a tap outside
      // cancels instead.
      { cancelable: true, onDismiss: () => resolve(null) },
    ),
  );
}

/**
 * The attachments held until their share or save ends, so a second hold can't stack a
 * sheet. Per attachment, so one hold that never settles can't block every other one.
 */
const holding = new Set<string>();

/**
 * The hold action for an attachment, or none past what the phone opens. It downloads and
 * decrypts the file if it is not open yet, then shares it: the share sheet on iOS, a menu of
 * share or save on Android (asked first, so a cancel downloads nothing). A hold on an
 * attachment whose hold is still running is ignored. ponytail: nothing shows while a large
 * file downloads for a hold; show "Opening…" on the held view if that wait confuses people.
 */
function holdAction(
  attachment: Attachment,
  openFile: OpenFile,
): (() => void) | undefined {
  if (attachment.fileSize > OPEN_LIMIT) return undefined;
  const label = attachmentLabel(attachment);
  return () => {
    if (holding.has(attachment.id)) return;
    holding.add(attachment.id);
    (async () => {
      const choice =
        Platform.OS === 'ios' ? 'share' : await shareOrSaveMenu(label);
      if (!choice) return;
      const uri = await openFile(attachment, OPEN_LIMIT + OVERHEAD);
      // The cache keeps the file while the share sheet or the save reads it.
      const release = holdFile(uri);
      try {
        if (Platform.OS === 'ios') await Share.share({ url: uri });
        else if (choice === 'share') await shareAttachment(uri);
        else await saveAttachment(uri);
      } finally {
        release();
      }
    })()
      .catch(error => {
        const message = openError(error);
        Alert.alert(
          label,
          message === TRY_AGAIN ? "Couldn't open. Hold to try again" : message,
        );
      })
      .finally(() => {
        holding.delete(attachment.id);
      });
  };
}

/** What a failed open tells the user, by the native failure code. */
function openError(error: unknown): string {
  switch (nativeErrorCode(error)) {
    case 'E_CONCORD_CRYPTO_AUTHENTICATIONFAILED':
      return "Can't open: the file is damaged or was changed";
    case 'E_CONCORD_CRYPTO_UNSUPPORTEDFORMAT':
      return 'Update the app to open this file';
    case 'E_CONCORD_CRYPTO_TOOLARGE':
      return 'Too large to open on this phone';
    default:
      return TRY_AGAIN;
  }
}

/**
 * An attachment, by the shared display policy: photos, animated images and videos show inline
 * (up to 64 MiB on their own, animated ones by the GIF rules); text previews; anything else is
 * a card that downloads only when tapped, then opens in the iOS previewer. A long press on any
 * of them is the only way to share or save it.
 */
export function AttachmentView({
  attachment,
  openFile,
  visible,
  auto,
  still,
}: Readonly<{
  attachment: Attachment;
  openFile: OpenFile;
  visible: boolean;
  auto: boolean | null;
  still: boolean;
}>) {
  const { fileType, fileSize } = attachment;
  const label = attachmentLabel(attachment);
  // Too many pixels to draw: the file still opens from a card.
  const [huge, setHuge] = useState(false);
  // A file sent as small is held to that: the auto-load cap applies to the actual bytes.
  const open = useCallback(async () => {
    const uri = await openFile(
      attachment,
      (attachment.fileSize > AUTO_LIMIT ? OPEN_LIMIT : AUTO_LIMIT) + OVERHEAD,
    );
    const { width, height } = await attachmentImageSize(uri);
    if (width * height > MAX_PIXELS) {
      setHuge(true);
      return null;
    }
    // The header's size ignores EXIF rotation, so the shape still comes from the loaded image.
    return { uri };
  }, [openFile, attachment]);
  const mime = attachment.mimeType.split(';')[0].trim().toLowerCase();
  if (TEXT_TYPES.has(mime) && fileSize <= TEXT_LIMIT)
    return (
      <TextPreview
        attachment={attachment}
        openFile={openFile}
        visible={visible}
      />
    );
  if (
    (fileType === 'photo' || fileType === 'animated') &&
    fileSize <= OPEN_LIMIT &&
    !huge
  ) {
    const animated = fileType === 'animated';
    let prompt: string | null = null;
    if (fileSize > AUTO_LIMIT) prompt = `${label}, tap to load`;
    else if (animated) prompt = gifPrompt(auto, still);
    return (
      <InlineImage
        label={label}
        prompt={prompt}
        active={visible && (!animated || auto !== null)}
        open={open}
        onHold={holdAction(attachment, openFile)}
      />
    );
  }
  if (fileType === 'video' && fileSize <= OPEN_LIMIT)
    return (
      <VideoView attachment={attachment} openFile={openFile} active={visible} />
    );
  return <FileCard attachment={attachment} openFile={openFile} />;
}

/**
 * A video, inline and paused until played. It preloads once on screen up to 64 MiB; a larger
 * one asks first, as on desktop. One that cannot be fetched says why and retries on a tap, as
 * photos do; one the phone cannot play says so, naming its format. A hold shares or saves it.
 */
function VideoShareFallback({
  label,
  fmt,
  sharing,
  message,
  failure,
  holdHint,
  hold,
  onPress,
}: Readonly<{
  label: string;
  fmt: string;
  sharing: boolean;
  message: string;
  failure: string | null;
  holdHint?: string;
  hold: ReturnType<typeof holdProps>;
  onPress: () => void;
}>) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open or share ${fmt} video`}
      disabled={sharing}
      onPress={onPress}
      {...hold}
    >
      <Text style={styles.attachment}>{label}</Text>
      <Text style={styles.hint}>{sharing ? 'Preparing video…' : message}</Text>
      {failure !== null ? <Text style={styles.hint}>{failure}</Text> : null}
      {holdHint ? <Text style={styles.hint}>{holdHint}</Text> : null}
    </Pressable>
  );
}

function VideoView({
  attachment,
  openFile,
  active,
}: Readonly<{
  attachment: Attachment;
  openFile: OpenFile;
  active: boolean;
}>) {
  const label = attachmentLabel(attachment);
  const large = attachment.fileSize > AUTO_LIMIT;
  const hold = holdProps(holdAction(attachment, openFile));
  const [tapped, setTapped] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [uri, setUri] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [unplayable, setUnplayable] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shape, setShape] = useState<{ width: number; height: number }>();
  const iosWebmFallback =
    Platform.OS === 'ios' && isWebmMime(attachment.mimeType);
  const load = active && !iosWebmFallback && (!large || tapped);
  useEffect(() => {
    setFailure(null);
    if (!load) return;
    let live = true;
    let release: (() => void) | undefined;
    // A file sent as small is held to that, as for photos.
    openFile(attachment, (large ? OPEN_LIMIT : AUTO_LIMIT) + OVERHEAD).then(
      next => {
        if (!live) return;
        // The player reads the file while mounted, so the cache must keep it. The hold starts
        // here rather than after the render, before the next open can evict anything.
        release = holdFile(next);
        setUri(next);
      },
      error => {
        if (live) setFailure(openError(error));
      },
    );
    return () => {
      live = false;
      release?.();
    };
  }, [openFile, attachment, large, load, attempt]);
  const handleOpenOrShare = () => {
    if (sharing) return;
    setSharing(true);
    setFailure(null);
    openFile(attachment, OPEN_LIMIT + OVERHEAD)
      .then(async next => {
        const release = holdFile(next);
        try {
          if (Platform.OS === 'ios') {
            await Share.share({ url: next });
          } else {
            await shareAttachment(next);
          }
        } finally {
          release();
        }
      })
      .catch(error => {
        setFailure(openError(error));
      })
      .finally(() => {
        setSharing(false);
      });
  };

  if (iosWebmFallback) {
    const fmt = videoFormat(attachment.mimeType);
    return (
      <VideoShareFallback
        label={label}
        fmt={fmt}
        sharing={sharing}
        message={`${fmt} playback isn't supported inline on iOS. Tap to open or share.`}
        failure={failure}
        hold={hold}
        onPress={handleOpenOrShare}
      />
    );
  }
  if (unplayable) {
    const fmt = videoFormat(attachment.mimeType);
    return (
      <VideoShareFallback
        label={label}
        fmt={fmt}
        sharing={sharing}
        message={`This phone can't play this video (${fmt}). Tap to open or share.`}
        failure={failure}
        holdHint={HOLD_HINT}
        hold={hold}
        onPress={handleOpenOrShare}
      />
    );
  }
  if (large && !tapped)
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setTapped(true)}
        {...hold}
      >
        <Text style={styles.attachment}>
          {`Large video, ${formatSize(attachment.fileSize)}. Tap to play`}
        </Text>
      </Pressable>
    );
  if (failure !== null)
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setAttempt(n => n + 1)}
        {...hold}
      >
        <Text style={styles.attachment}>{label}</Text>
        <Text style={styles.hint}>{failure}</Text>
      </Pressable>
    );
  if (!uri)
    return (
      <Pressable {...hold}>
        <Text style={styles.attachment}>{label}</Text>
        {load && <Text style={styles.hint}>Downloading…</Text>}
      </Pressable>
    );
  // ponytail: the player sets the iOS audio session for playback; pass
  // disableAudioSessionManagement once calls share that session.
  return (
    <View>
      {/* The player's controls take touches on the picture, so the hold is on this label. */}
      <Pressable {...hold}>
        <Text style={styles.hint}>{label}</Text>
      </Pressable>
      <Video
        accessibilityLabel={label}
        // Android buffers even a paused player, so each keeps only seconds of a local file.
        source={{ uri, bufferConfig: VIDEO_BUFFER }}
        controls
        paused
        // Decrypted video stays on this phone, so no AirPlay; a hold shares it instead.
        allowsExternalPlayback={false}
        resizeMode="contain"
        style={[styles.gif, fit(shape?.width, shape?.height)]}
        onLoad={({ naturalSize: { width, height } }) => {
          if (width > 0 && height > 0) setShape({ width, height });
        }}
        onError={() => setUnplayable(true)}
      />
    </View>
  );
}

const WEBM_MIME_RE = /^(?:video|audio)\/webm(?:$|;)/i;

/** True when a MIME type identifies a WebM container (unsupported inline by AVPlayer on iOS). */
export function isWebmMime(mimeType: string): boolean {
  return WEBM_MIME_RE.test(mimeType.trim());
}

/** "WEBM": a video's format by its file extension, else its MIME subtype. */
function videoFormat(mimeType: string): string {
  const known = extension(mimeType);
  if (known !== 'bin') return known.toUpperCase();
  const subtype = mimeType.split(';')[0].split('/')[1]?.trim();
  return subtype ? subtype.toUpperCase() : 'UNKNOWN';
}

/**
 * Whether text may need more than the collapsed lines. ponytail: a guess from line lengths that
 * errs towards showing Expand; measure the laid-out text if a needless Expand bothers anyone.
 */
function overflows(text: string): boolean {
  if (text.length > COLLAPSED_CHARS) return true;
  let lines = 0;
  for (const line of text.split('\n')) {
    lines += Math.max(1, Math.ceil(line.length / LINE_CHARS));
    if (lines > PREVIEW_LINES) return true;
  }
  return false;
}

/**
 * A text or Markdown file, preloaded once on screen into a collapsed preview under its label,
 * which expands it on a tap and shares the whole file on a hold. Both show as plain text, and an
 * expanded preview stops at 64 KB. If it cannot be read, only a file card shows.
 */
function TextPreview({
  attachment,
  openFile,
  visible,
}: Readonly<{ attachment: Attachment; openFile: OpenFile; visible: boolean }>) {
  const [preview, setPreview] = useState<{
    text: string;
    long: boolean;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    openFile(attachment, TEXT_LIMIT + OVERHEAD)
      .then(uri => {
        // Gone from the screen: the plaintext stays in its file, not in JavaScript.
        if (!live) throw new Error('Closed');
        return readAttachmentText(uri, TEXT_LIMIT);
      })
      .then(
        read => {
          if (live) setPreview({ text: read, long: overflows(read) });
        },
        () => {
          if (live) setFailed(true);
        },
      );
    return () => {
      live = false;
    };
  }, [visible, openFile, attachment]);
  if (failed) return <FileCard attachment={attachment} openFile={openFile} />;
  const hold = holdProps(holdAction(attachment, openFile));
  if (preview === null)
    return (
      <Pressable {...hold}>
        <Text style={styles.attachment}>{attachmentLabel(attachment)}</Text>
      </Pressable>
    );
  const { text, long } = preview;
  const toggle = () => setExpanded(open => !open);
  return (
    <View>
      <Pressable
        accessibilityRole={long ? 'button' : undefined}
        accessibilityState={long ? { expanded } : undefined}
        onPress={long ? toggle : undefined}
        {...hold}
      >
        <Text style={styles.attachment}>{attachmentLabel(attachment)}</Text>
        <Text style={styles.hint}>{HOLD_HINT}</Text>
      </Pressable>
      <Text
        style={styles.text}
        selectable
        numberOfLines={expanded ? undefined : PREVIEW_LINES}
      >
        {text.slice(0, expanded ? EXPANDED_CHARS : COLLAPSED_CHARS)}
      </Text>
      {expanded && text.length > EXPANDED_CHARS ? (
        <Text style={styles.hint}>
          Showing the first 64 KB. Hold to share or save the whole file.
        </Text>
      ) : null}
      {long ? (
        <Pressable accessibilityRole="button" onPress={toggle}>
          <Text style={styles.hint}>
            {expanded
              ? 'Collapse'
              : `Expand (${formatSize(attachment.fileSize)})`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * A file that waits for a tap, then downloads, decrypts and shows in the iOS previewer, inside
 * the app. Android has no previewer yet, so there only a hold opens it.
 */
function FileCard({
  attachment,
  openFile,
}: Readonly<{ attachment: Attachment; openFile: OpenFile }>) {
  const [state, setState] = useState<string | null>(null);
  const tooLarge = attachment.fileSize > OPEN_LIMIT;
  const ios = Platform.OS === 'ios';
  const press = async () => {
    setState('Opening…');
    try {
      const uri = await openFile(attachment, OPEN_LIMIT + OVERHEAD);
      setState((await previewAttachment(uri)) ? null : CANT_PREVIEW);
    } catch (error) {
      setState(openError(error));
    }
  };
  let hint =
    state ?? (ios ? HOLD_HINT : `No preview on Android yet. ${HOLD_HINT}`);
  if (tooLarge) hint = 'Too large to open on this phone';
  return (
    <Pressable
      accessibilityRole={ios ? 'button' : undefined}
      disabled={tooLarge || state === 'Opening…'}
      onPress={ios ? press : undefined}
      {...holdProps(holdAction(attachment, openFile))}
    >
      <Text style={styles.attachment}>{attachmentLabel(attachment)}</Text>
      <Text style={styles.hint}>{hint}</Text>
    </Pressable>
  );
}

const KINDS = new Map([
  ['photo', 'Photo'],
  ['animated', 'Animated image'],
  ['video', 'Video'],
  ['audio', 'Audio'],
]);

/** "2.0 KB": 1024-based with one decimal, as desktop's formatFileSize. */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MIB) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / MIB).toFixed(1)} MB`;
}

/** "Photo, 2.0 KB": what the attachment is, before anything is downloaded. */
function attachmentLabel({ fileType, fileSize }: Attachment): string {
  return `${KINDS.get(fileType) ?? 'File'}, ${formatSize(fileSize)}`;
}

// One attachment downloads at a time, each with fresh headers when its turn comes. Opened
// files are kept (in the app cache, emptied at sign-out and at the next launch) so scrolling
// back does not download them again, up to KEEP_BYTES; past that the oldest are deleted.
let attachmentQueue: Promise<unknown> = Promise.resolve();
type Opened = { open: Promise<string>; size: number; uri?: string };
type OpenedCache = { gen: number; files: Map<string, Opened> };
const openedFiles = new WeakMap<ConcordApi, OpenedCache>();
/** Decrypted bytes kept at once, as on desktop, counted from the files rather than the server. */
const KEEP_BYTES = 256 * MIB;
/** How many players on screen read each decrypted file; eviction skips these. */
const heldFiles = new Map<string, number>();

/** Keeps the cache from deleting a file until the returned release is called. */
function holdFile(uri: string): () => void {
  heldFiles.set(uri, (heldFiles.get(uri) ?? 0) + 1);
  return () => {
    const left = (heldFiles.get(uri) ?? 1) - 1;
    if (left > 0) heldFiles.set(uri, left);
    else heldFiles.delete(uri);
  };
}

export function openCached(
  api: ConcordApi,
  chat: string,
  conversation: Pick<Conversation, 'openAttachment'>,
  a: Attachment,
  limit: number,
): Promise<string> {
  const gen = useSecurityStore.getState().attachmentCacheGen;
  let cache = openedFiles.get(api);
  if (!cache || cache.gen !== gen) {
    if (cache) heldFiles.clear();
    cache = { gen, files: new Map() };
    openedFiles.set(api, cache);
  }
  const files = cache.files;
  // Per conversation: a file id the server lists in another chat must decrypt again, under
  // that chat's key, rather than show this chat's plaintext.
  const key = `${chat}:${a.id}`;
  const known = files.get(key);
  if (known) return known.open;
  const file = attachmentQueue.then(() =>
    conversation.openAttachment(a, limit),
  );
  attachmentQueue = file.catch(() => {});
  const entry: Opened = { open: file.then(f => f.uri), size: 0 };
  files.set(key, entry);
  file.then(
    ({ size, uri }) => {
      if (useSecurityStore.getState().attachmentCacheGen !== gen) {
        if (files.get(key) === entry) files.delete(key);
        return;
      }
      // Opens finish in queue order, so every earlier entry already has its size.
      entry.size = size;
      entry.uri = uri;
      let kept = 0;
      for (const other of files.values()) kept += other.size;
      // Map order is insertion order, so the first entries are the oldest; this one stays.
      for (const [old, other] of files) {
        if (kept <= KEEP_BYTES || other === entry) break;
        // ponytail: held files stay even past KEEP_BYTES; they go once released and over again.
        if (other.uri && heldFiles.has(other.uri)) continue;
        files.delete(old);
        kept -= other.size;
        other.open.then(deleteAttachment).catch(() => {});
      }
    },
    // A failure is forgotten, so a tap tries again.
    () => {
      if (files.get(key) === entry) files.delete(key);
    },
  );
  return entry.open;
}

/** The phone's reduce-motion setting, live. */
export function useReduceMotion(): boolean {
  const [still, setStill] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled().then(
      on => {
        if (live) setStill(on);
      },
      () => {},
    );
    const subscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      setStill,
    );
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);
  return still;
}

/** One DM conversation: decrypted history, live messages and a composer. */
export function Chat({
  dm,
  onBack,
  conversation: groupConversation,
  onOpenGroupInfo,
  open = (api, identity, id, me) => new Conversation(api, identity, id, me),
}: Readonly<{
  dm: DmSummary;
  onBack: () => void;
  conversation?: DMConversation;
  onOpenGroupInfo?: () => void;
  open?: (...args: ConstructorParameters<typeof Conversation>) => Pick<
    Conversation,
    | 'lines'
    | 'dropped'
    | 'onChange'
    | 'start'
    | 'send'
    | 'close'
    | 'openAttachment'
  > & {
    toggleReaction?: Conversation['toggleReaction'];
    loadOlder?: Conversation['loadOlder'];
    hasOlder?: boolean;
    loadingOlder?: boolean;
    sendTyping?: Conversation['sendTyping'];
    activeTypers?: string[];
    editMessage?: Conversation['editMessage'];
    deleteMessage?: Conversation['deleteMessage'];
    togglePin?: Conversation['togglePin'];
    unpinMessage?: Conversation['unpinMessage'];
    loadPins?: Conversation['loadPins'];
  };
}>) {
  const theme = useTheme();
  const messageDensity = useUIStore(s => s.density);
  const isCompact = messageDensity === 'compact';
  const { api, identity, stage } = useSession();
  const insets = useSafeAreaInsets();
  // The keyboard already covers the bottom bar, so drop that inset while it is open.
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    // iOS fires Will events in step with the avoiding view's animation; Android has only Did.
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(
      ios ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setKeyboardOpen(true),
    );
    const hide = Keyboard.addListener(
      ios ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboardOpen(false),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const me = stage.kind === 'signed_in' ? stage.userId : '';
  const conversation = useMemo(
    () => (api && identity ? open(api, identity, dm.id, me) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one conversation per screen
    [api, identity, dm.id, me],
  );
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reactionMessageId, setReactionMessageId] = useState<string | null>(
    null,
  );
  const [replyTarget, setReplyTarget] = useState<ChatLine | null>(null);
  const [editTarget, setEditTarget] = useState<ChatLine | null>(null);
  const [actionTarget, setActionTarget] = useState<ChatLine | null>(null);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [emojiPicker, setEmojiPicker] = useState<
    { mode: 'compose' } | { mode: 'react'; messageId: string } | null
  >(null);
  const [gifPickerOpen, setGifPickerOpen] = useState(false);
  const pendingSeenGifSlugs = useRef<Set<string>>(new Set());
  const lastTypingSentRef = useRef(0);
  const [draft, setDraft] = useState(() =>
    useDraftMessageStore.getState().getDraft(dm.id),
  );
  const draftRef = useRef(draft);
  const [sending, setSending] = useState(false);

  const updateDraft = useCallback(
    (next: string) => {
      draftRef.current = next;
      setDraft(next);
      if (next) {
        useDraftMessageStore.getState().setDraft(dm.id, next);
      } else {
        useDraftMessageStore.getState().clearDraft(dm.id);
      }
    },
    [dm.id],
  );

  useEffect(() => {
    const initial = useDraftMessageStore.getState().getDraft(dm.id);
    draftRef.current = initial;
    setDraft(initial);
  }, [dm.id]);
  const liveConversation = useRef<typeof conversation>(null);
  // null until the privacy setting arrives; a failed read counts as off.
  const [autoGifs, setAutoGifs] = useState<boolean | null>(null);
  // Messages that have been on screen; a GIF starts loading once its message has.
  const [seen, markSeen] = useReducer(
    (prev: ReadonlySet<string>, ids: string[]) =>
      ids.every(id => prev.has(id)) ? prev : new Set([...prev, ...ids]),
    new Set<string>(),
  );
  const onViewable = useRef((info: { viewableItems: ListViewToken[] }) =>
    markSeen(info.viewableItems.map(v => v.key)),
  ).current;
  const still = useReduceMotion();
  const attachmentCacheGen = useSecurityStore(s => s.attachmentCacheGen);
  const listState = useMemo(
    () => ({ seen, autoGifs, still, attachmentCacheGen }),
    [seen, autoGifs, still, attachmentCacheGen],
  );
  const openFile = useCallback<OpenFile>(
    (a, limit) =>
      api && conversation
        ? openCached(api, dm.id, conversation, a, limit)
        : Promise.reject(new Error('Not signed in')),
    [api, dm.id, conversation],
  );

  const lines = conversation?.lines ?? EMPTY_LINES;
  // Native modals sit above the app lock. Drop the selection and its pending
  // reads on lock, just as when the message disappears.
  const locked = useSecurityStore(s => s.locked);
  const reactionMessage =
    !reactionMessageId || locked
      ? null
      : (lines.find(
          line => line.id === reactionMessageId && hasReactions(line),
        ) ?? null);
  useEffect(() => {
    if (!api || typeof api.loadGifsAutomatically !== 'function') return;
    let live = true;
    api.loadGifsAutomatically().then(
      on => {
        if (live) setAutoGifs(on);
      },
      () => {
        if (live) setAutoGifs(false);
      },
    );
    return () => {
      live = false;
    };
  }, [api]);

  useEffect(() => {
    if (!conversation) return;
    liveConversation.current = conversation;
    let live = true;
    setLoading(true);
    setSending(false);
    setError(null);
    setReplyTarget(null);
    setEditTarget(null);
    setActionTarget(null);
    setPinsOpen(false);
    setEmojiPicker(null);
    setGifPickerOpen(false);
    lastTypingSentRef.current = 0;
    conversation.onChange = () => {
      if (live) refresh();
    };
    conversation
      .start()
      .catch(e => {
        if (live) setError(describeError(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
      if (lastTypingSentRef.current > 0) {
        conversation.sendTyping?.(false);
        lastTypingSentRef.current = 0;
      }
      liveConversation.current = null;
      conversation.onChange = null;
      conversation.close();
    };
  }, [conversation]);

  useEffect(() => {
    if (reactionMessageId && !reactionMessage) setReactionMessageId(null);
  }, [reactionMessage, reactionMessageId]);

  useEffect(() => {
    if (locked) {
      setActionTarget(null);
      setPinsOpen(false);
      setEmojiPicker(null);
      setGifPickerOpen(false);
    }
  }, [locked]);

  const emitTyping = useCallback(
    (active: boolean) => {
      if (!conversation?.sendTyping) return;
      if (active) {
        const now = Date.now();
        if (now - lastTypingSentRef.current < TYPING_THROTTLE_MS) return;
        lastTypingSentRef.current = now;
      } else {
        lastTypingSentRef.current = 0;
      }
      conversation.sendTyping(active);
    },
    [conversation],
  );

  const toggleReaction = async (
    messageId: string,
    emoji: string,
  ): Promise<void> => {
    if (
      !conversation?.toggleReaction ||
      liveConversation.current !== conversation
    )
      return;
    setError(null);
    try {
      await conversation.toggleReaction(messageId, emoji);
    } catch (reason) {
      if (liveConversation.current === conversation)
        setError(describeError(reason));
    }
  };

  const handleStartEdit = (line: ChatLine) => {
    setReplyTarget(null);
    setEditTarget(line);
    updateDraft(line.text);
  };

  const handleCancelComposerMode = () => {
    if (editTarget) {
      setEditTarget(null);
      updateDraft('');
    }
    setReplyTarget(null);
  };

  const handleTogglePin = (line: ChatLine) => {
    if (!conversation?.togglePin) return;
    setError(null);
    conversation.togglePin(line.id).catch(err => {
      if (liveConversation.current === conversation) {
        setError(describeError(err));
      }
    });
  };

  const handleConfirmDelete = (line: ChatLine) => {
    const deleteFn = conversation?.deleteMessage;
    if (!conversation || !deleteFn) return;
    Alert.alert('Delete message?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          deleteFn
            .call(conversation, line.id)
            .then(res => {
              if (!res.ok && liveConversation.current === conversation) {
                setError(describeDeleteRefusal(res.refusal));
              }
            })
            .catch(err => {
              if (liveConversation.current === conversation) {
                setError(describeError(err));
              }
            });
        },
      },
    ]);
  };

  const handleBlockUser = (line: ChatLine) => {
    if (!api || typeof api.blockUser !== 'function' || !line.userId) return;
    const label = line.sender || 'this user';
    Alert.alert(`Block ${label}?`, 'They will no longer be able to message you.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Block',
        style: 'destructive',
        onPress: () => {
          api.blockUser(line.userId).catch(err => {
            if (liveConversation.current === conversation) {
              setError(describeError(err));
            }
          });
        },
      },
    ]);
  };

  const handleSendGif = (slug: string) => {
    if (
      !conversation ||
      liveConversation.current !== conversation ||
      sending ||
      loading
    ) {
      return;
    }
    const activeReplyId = replyTarget?.id;
    pendingSeenGifSlugs.current.add(slug);
    setSending(true);
    setError(null);
    setReplyTarget(null);
    conversation
      .send('', { gifSlug: slug, replyToId: activeReplyId })
      .catch(e => {
        pendingSeenGifSlugs.current.delete(slug);
        if (liveConversation.current === conversation) {
          setError(describeError(e));
        }
      })
      .finally(() => {
        if (liveConversation.current === conversation) setSending(false);
      });
  };

  const send = async () => {
    const text = draft.trim();
    if (!conversation || liveConversation.current !== conversation || !text)
      return;
    emitTyping(false);
    setSending(true);
    setError(null);
    const activeEdit = editTarget;
    const activeReply = replyTarget;
    // Cleared now, so edits made while sending are kept; restored if the send fails.
    updateDraft('');
    if (activeEdit) {
      setEditTarget(null);
    } else if (activeReply) {
      setReplyTarget(null);
    }
    try {
      await dispatchComposerSubmit(conversation, text, activeEdit, activeReply);
    } catch (e) {
      if (liveConversation.current === conversation) {
        if (activeEdit) setEditTarget(activeEdit);
        else if (activeReply) setReplyTarget(activeReply);
        updateDraft(draftRef.current || text);
        setError(describeError(e));
      }
    } finally {
      if (liveConversation.current === conversation) setSending(false);
    }
  };

  const triggerLoadOlder = () => {
    if (
      !conversation?.loadOlder ||
      !conversation.hasOlder ||
      conversation.loadingOlder
    ) {
      return;
    }
    conversation.loadOlder().catch(e => {
      if (liveConversation.current === conversation) {
        setError(describeError(e));
      }
    });
  };

  const reversedLines = [...lines].reverse();

  const renderListFooter = () => {
    if (conversation?.loadingOlder) {
      return (
        <Text style={[styles.paginationText, { color: theme.textMuted }]}>
          Loading older messages…
        </Text>
      );
    }
    if (conversation?.hasOlder) {
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Load older messages"
          onPress={triggerLoadOlder}
          style={styles.paginationBtn}
        >
          <Text style={[styles.paginationText, { color: theme.linkColor }]}>
            Load older messages
          </Text>
        </Pressable>
      );
    }
    return undefined;
  };

  const dmConversation = useDMStore(s =>
    s.conversations.find(c => c.id === dm.id),
  );
  const mentionContext = useMemo<MentionResolveContext>(() => {
    const members = new Map<string, string>();
    const displayNames = new Map<string, string>();
    for (const p of dmConversation?.participants ?? []) {
      if (p.username) {
        members.set(p.username.toLowerCase(), p.userId);
      }
      if (p.displayName) {
        displayNames.set(p.displayName.toLowerCase(), p.userId);
      }
    }
    return { members, displayNames, roles: new Map() };
  }, [dmConversation?.participants]);

  const renderMessageText = (item: ChatLine) => {
    if (!item.text) return null;
    if (item.unreadable) {
      return (
        <Text style={[styles.unreadable, { color: theme.textMuted }]}>
          {item.text}
        </Text>
      );
    }
    return (
      <MessageMarkdown
        text={item.text}
        embedsSuppressed={item.embedsSuppressed}
        mentionContext={mentionContext}
      />
    );
  };

  const renderMessageMeta = (item: ChatLine, isMine: boolean, displayName: string) => {
    const timestamp = formatMessageTime(item.createdAt);
    return (
      <View style={styles.metaRow}>
        {isMine ? null : <Avatar name={displayName} size={22} />}
        <Text style={[styles.sender, { color: theme.accent }]}>
          {displayName}
        </Text>
        {timestamp ? (
          <Text style={[styles.timestamp, { color: theme.textTertiary }]}>
            {timestamp}
          </Text>
        ) : null}
      </View>
    );
  };

  const loadPins = useCallback(
    () => (conversation?.loadPins ? conversation.loadPins() : Promise.resolve([])),
    [conversation],
  );

  const handleUnpin = useCallback(
    async (id: string) => {
      if (conversation?.unpinMessage) {
        await conversation.unpinMessage(id);
      } else if (conversation?.togglePin) {
        await conversation.togglePin(id);
      }
    },
    [conversation],
  );

  const linesById = useMemo(() => {
    const map = new Map<string, ChatLine>();
    for (const l of lines) {
      map.set(l.id, l);
    }
    return map;
  }, [lines]);

  const renderReplyPreview = (replyToId: string) => {
    const target = linesById.get(replyToId);
    let quote = 'Original message unavailable';
    if (target) {
      const author = target.userId === me ? 'You' : target.sender || dm.title;
      quote = `${author}: ${target.text || '(Attachment or GIF)'}`;
    }
    return (
      <View style={[styles.replyQuote, { borderLeftColor: theme.accent }]}>
        <Text
          numberOfLines={1}
          style={[styles.replyQuoteText, { color: theme.textMuted }]}
        >
          {quote}
        </Text>
      </View>
    );
  };

  const modeBarLabel = formatModeBarLabel(editTarget, replyTarget, me, dm.title);

  const renderMessageItem = ({ item }: { item: ChatLine }) => {
    // Because `reversedLines` is newest-first, find chronological predecessor safely.
    const idx = reversedLines.indexOf(item);
    const prev = idx >= 0 ? reversedLines[idx + 1] : undefined;
    const grouped = shouldGroupWithPrevious(prev, item);
    const isMine = item.userId === me;
    const displayName = isMine ? 'You' : item.sender || dm.title;
    return (
      <View
        style={[
          styles.bubble,
          isCompact ? styles.bubbleCompact : styles.bubbleComfortable,
          grouped ? styles.bubbleGrouped : null,
          { backgroundColor: isMine ? theme.bgActive : theme.bgSecondary },
          isMine ? styles.mine : null,
        ]}
      >
        <Pressable
          onLongPress={() => setActionTarget(item)}
          accessibilityActions={[
            { name: 'reply', label: 'Reply' },
            { name: 'actions', label: 'Message actions' },
          ]}
          onAccessibilityAction={e => {
            if (e.nativeEvent.actionName === 'reply') {
              setEditTarget(null);
              setReplyTarget(item);
            } else if (e.nativeEvent.actionName === 'actions') {
              setActionTarget(item);
            }
          }}
        >
          {item.replyToId ? renderReplyPreview(item.replyToId) : null}
          {item.pinnedAt ? (
            <View style={styles.pinnedBadgeRow}>
              <Icon name="pin" size={12} color={theme.accent} />
              <Text style={[styles.pinnedBadge, { color: theme.accent }]}>
                Pinned
              </Text>
            </View>
          ) : null}
          {grouped ? null : renderMessageMeta(item, isMine, displayName)}
          {renderMessageText(item)}
          {item.editedAt ? (
            <Text style={[styles.editedTag, { color: theme.textTertiary }]}>
              (edited)
            </Text>
          ) : null}
        </Pressable>
        {item.text ? (
          <LinkPreviewList
            messageId={item.id}
            text={item.text}
            embedsSuppressed={item.embedsSuppressed}
            decryptFailed={item.unreadable}
          />
        ) : null}
        {item.gifSlug && api ? (
          <GifView
            api={api}
            slug={item.gifSlug}
            visible={seen.has(item.id) || pendingSeenGifSlugs.current.has(item.gifSlug)}
            auto={autoGifs}
            still={still}
          />
        ) : null}
        {item.attachments?.map(a => (
          <AttachmentView
            key={`${a.id}:${attachmentCacheGen}`}
            attachment={a}
            openFile={openFile}
            visible={seen.has(item.id)}
            auto={autoGifs}
            still={still}
          />
        ))}
        {isEmptyLine(item) ? <Text style={styles.unreadable}>Empty message</Text> : null}
        {hasReactions(item) ? (
          <View style={styles.reactions}>
            <View style={styles.reactionChips}>
              {item.reactions?.map(reaction => (
                <Pressable
                  key={reaction.emoji}
                  accessibilityRole="button"
                  accessibilityLabel={`${reaction.custom_emoji?.name ?? reaction.emoji}, ${reaction.count} reactions${reaction.me ? ', you reacted' : ''}`}
                  onPress={() => {
                    toggleReaction(item.id, reaction.emoji).catch(() => {});
                  }}
                  style={[
                    styles.reactionChip,
                    reaction.me ? styles.reactionMine : null,
                  ]}
                >
                  <Text style={styles.reactionText}>
                    {reaction.custom_emoji?.name ? `:${reaction.custom_emoji.name}:` : reaction.emoji} {reaction.count}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="View reactions"
              onPress={() => setReactionMessageId(item.id)}
              style={styles.viewReactions}
            >
              <Text style={styles.viewReactionsText}>View reactions</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  };

  const handleCopyMessage = useCallback((msg: ChatLine) => {
    copyToClipboard(msg.text, { sensitive: true }).catch(() => {
      setError("Couldn't copy message to clipboard.");
    });
  }, []);
  const contentReportingSupported = useContentReportStore(
    s => s.contentReportingSupported,
  );
  const handleReportMessage = useCallback(
    (msg: ChatLine) => {
      useContentReportStore.getState().openReport(api, {
        contextType: 'dm',
        contextId: dm.id,
        targetUserId: msg.userId,
        initialMessageId: msg.id,
        label: dm.title,
      });
    },
    [api, dm.id, dm.title],
  );

  const uploadScope = useMemo(
    () => ({ kind: 'dm' as const, id: dm.id }),
    [dm.id],
  );
  const handleAttachmentUploaded = useCallback(
    async ({ id }: Attachment) => {
      if (!conversation) throw new Error('Not connected');
      const replyId = replyTarget?.id;
      await conversation.send('', {
        attachmentIds: [id],
        ...(replyId ? { replyToId: replyId } : {}),
      });
      setReplyTarget(null);
    },
    [conversation, replyTarget],
  );
  const attachmentUpload = useAttachmentUpload({
    api,
    scope: uploadScope,
    locked,
    onUploaded: handleAttachmentUploaded,
    onError: setError,
  });

  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={[
        styles.screen,
        { backgroundColor: theme.bgPrimary, paddingTop: insets.top + 8 },
      ]}
    >
      <View style={[styles.bar, { borderBottomColor: theme.border }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={onBack}
          hitSlop={12}
          style={styles.backBtnRow}
        >
          <Icon name="chevron-left" size={20} color={theme.accent} />
          <Text style={[styles.back, { color: theme.accent }]}>Back</Text>
        </Pressable>
        <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
          {dm.title}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Pinned messages"
          onPress={() => setPinsOpen(true)}
          hitSlop={10}
          style={styles.headerAction}
        >
          <Icon name="pin" size={18} color={theme.accent} />
        </Pressable>
        {groupConversation?.isGroup && onOpenGroupInfo ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Group info"
            onPress={onOpenGroupInfo}
            hitSlop={12}
          >
            <Text style={[styles.back, { color: theme.accent }]}>Info</Text>
          </Pressable>
        ) : null}
      </View>
      <ChatStatusBanners
        error={error}
        dropped={Boolean(conversation?.dropped)}
        loading={loading && lines.length === 0}
        empty={!loading && lines.length === 0 && !error}
        theme={theme}
      />
      <FlatList
        style={styles.list}
        // Inverted, so the newest message sits above the composer.
        inverted
        data={reversedLines}
        keyExtractor={l => l.id}
        extraData={listState}
        onViewableItemsChanged={onViewable}
        onEndReached={triggerLoadOlder}
        onEndReachedThreshold={0.2}
        ListFooterComponent={renderListFooter}
        renderItem={renderMessageItem}
      />
      <ReactionSheet
        visible={reactionMessageId !== null}
        api={api}
        message={reactionMessage}
        onClose={() => setReactionMessageId(null)}
      />
      <MessageActionSheet
        visible={actionTarget !== null && !locked}
        message={actionTarget}
        isMine={actionTarget?.userId === me}
        onClose={() => setActionTarget(null)}
        onReply={msg => {
          setEditTarget(null);
          setReplyTarget(msg);
        }}
        onReact={(msg, emoji) => {
          toggleReaction(msg.id, emoji).catch(() => {});
        }}
        onOpenEmojiPicker={msg =>
          setEmojiPicker({ mode: 'react', messageId: msg.id })
        }
        onTogglePin={handleTogglePin}
        onEdit={handleStartEdit}
        onDelete={handleConfirmDelete}
        onBlockUser={handleBlockUser}
        onReport={contentReportingSupported ? handleReportMessage : undefined}
        onCopy={handleCopyMessage}
      />
      <PinnedMessagesModal
        visible={pinsOpen && !locked}
        loadPins={loadPins}
        onUnpin={handleUnpin}
        onClose={() => setPinsOpen(false)}
      />
      <EmojiPickerSheet
        visible={emojiPicker !== null && !locked}
        title={emojiPicker?.mode === 'react' ? 'Add reaction' : 'Emoji'}
        onSelect={emoji => {
          if (emojiPicker?.mode === 'react') {
            toggleReaction(emojiPicker.messageId, emoji).catch(() => {});
          } else {
            updateDraft(`${draftRef.current}${emoji}`);
          }
        }}
        onClose={() => setEmojiPicker(null)}
      />
      <GifPickerSheet
        visible={gifPickerOpen && !locked}
        api={api}
        onSelect={handleSendGif}
        onClose={() => setGifPickerOpen(false)}
      />
      {conversation?.activeTypers?.length ? (
        <View
          style={[
            styles.typingBar,
            { backgroundColor: theme.bgSecondary, borderTopColor: theme.border },
          ]}
        >
          <Text style={[styles.typingText, { color: theme.textMuted }]}>
            {formatTypingBanner(conversation.activeTypers)}
          </Text>
        </View>
      ) : null}
      {editTarget || replyTarget ? (
        <View
          style={[
            styles.modeBar,
            { backgroundColor: theme.bgTertiary, borderTopColor: theme.border },
          ]}
        >
          <Text
            numberOfLines={1}
            style={[styles.modeBarText, { color: theme.text }]}
          >
            {modeBarLabel}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel reply or edit"
            onPress={handleCancelComposerMode}
            hitSlop={8}
          >
            <Text style={[styles.modeBarCancel, { color: theme.linkColor }]}>
              Cancel
            </Text>
          </Pressable>
        </View>
      ) : null}
      <UploadProgressBar
        progress={attachmentUpload.progress}
        onCancel={attachmentUpload.cancel}
      />
      <ChatComposerBar
        draft={draft}
        sending={sending}
        loading={loading}
        uploading={attachmentUpload.uploading}
        isEditing={editTarget !== null}
        bottomPad={(keyboardOpen ? 0 : insets.bottom) + 8}
        theme={theme}
        onAttach={attachmentUpload.openPicker}
        onOpenEmoji={() => setEmojiPicker({ mode: 'compose' })}
        onOpenGif={() => setGifPickerOpen(true)}
        onChangeText={text => {
          recordUserActivity();
          updateDraft(text);
          emitTyping(text.length > 0);
        }}
        onSubmit={send}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgPrimary },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 8,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  back: { color: colors.accent, fontSize: 16, marginRight: 12 },
  title: { flex: 1, color: colors.text, fontSize: 18, fontWeight: '700' },
  note: { color: colors.textMuted, padding: 16, fontSize: 15 },
  error: { color: colors.danger, paddingHorizontal: 16, paddingTop: 8 },
  list: { flex: 1 },
  bubble: {
    alignSelf: 'flex-start',
    maxWidth: '80%',
    marginHorizontal: 12,
    marginVertical: 4,
    padding: 10,
    borderRadius: 12,
    backgroundColor: colors.bgSecondary,
  },
  bubbleCompact: {
    marginTop: 4,
    marginBottom: 1,
    paddingVertical: 6,
  },
  bubbleComfortable: {
    marginTop: 8,
    marginBottom: 2,
    paddingVertical: 9,
  },
  bubbleGrouped: {
    marginTop: 2,
  },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.bgActive },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  sender: { color: colors.accent, fontSize: 12, fontWeight: '700' },
  timestamp: { fontSize: 11 },
  editedTag: { fontSize: 11, marginTop: 2 },
  paginationBtn: { alignItems: 'center', paddingVertical: 10 },
  paginationText: { fontSize: 13, textAlign: 'center', paddingVertical: 6 },
  text: { color: colors.text, fontSize: 16 },
  unreadable: { color: colors.textMuted, fontSize: 15, fontStyle: 'italic' },
  attachment: { color: colors.textMuted, fontSize: 15 },
  hint: { color: colors.accent, fontSize: 13, marginTop: 2 },
  gif: { borderRadius: 8, marginTop: 2 },
  gifWrap: { alignSelf: 'flex-start', gap: 2 },
  gifAttribution: { color: colors.textTertiary, fontSize: 10, fontWeight: '600' },
  reactions: { marginTop: 6, gap: 4 },
  reactionChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  reactionChip: {
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: colors.bgPrimary,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
  },
  reactionMine: {
    borderColor: colors.accent,
    backgroundColor: colors.bgActive,
  },
  reactionText: { color: colors.text, fontSize: 13 },
  viewReactions: { alignSelf: 'flex-start', paddingVertical: 2 },
  viewReactionsText: { color: colors.accent, fontSize: 13 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    padding: 8,
    borderTopColor: colors.border,
    borderTopWidth: StyleSheet.hairlineWidth,
    backgroundColor: colors.bgSecondary,
  },
  input: {
    flex: 1,
    maxHeight: 120,
    color: colors.text,
    fontSize: 16,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 18,
    backgroundColor: colors.bgPrimary,
  },
  send: { paddingHorizontal: 14, paddingVertical: 10 },
  sendText: { color: colors.accent, fontSize: 16, fontWeight: '700' },
  headerAction: { marginRight: 10 },
  backBtnRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  replyQuote: {
    borderLeftWidth: 2,
    paddingLeft: 8,
    marginBottom: 4,
  },
  replyQuoteText: { fontSize: 12 },
  pinnedBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 2,
  },
  pinnedBadge: { fontSize: 11, fontWeight: '600' },
  typingBar: {
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  typingText: { fontSize: 12, fontStyle: 'italic' },
  modeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  modeBarText: { flex: 1, fontSize: 13, fontWeight: '600' },
  modeBarCancel: { fontSize: 13, fontWeight: '600', marginLeft: 12 },
  toolBtn: { paddingHorizontal: 6, paddingVertical: 8 },
  toolIcon: { fontSize: 20 },
  gifBtnText: { fontSize: 12, fontWeight: '800' },
});
