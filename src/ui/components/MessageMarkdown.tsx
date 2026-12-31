/**
 * Pure React Native safe Markdown, @mention, and HTTPS-only link renderer.
 * Zero WebView, zero HTML injection, linear scanning (no backtracking regexes).
 */
import { type ReactNode } from 'react';
import {
  Alert,
  Linking,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { parseStrictUri } from '../../core/ssoCallback';
import {
  DEFAULT_LINK_PREVIEW_POLICY,
  LINK_PREVIEW_LIMITS,
} from '../../utils/linkPreview';
import {
  type MentionResolveContext,
  parseMentions,
} from '../../utils/mentions';
import { evaluateMessageLinkPreview } from '../../utils/messageSanitizer';
import { isRenderableMarkdown } from '../../utils/renderableMarkdown';
import { utf8Encode } from '../../utils/utf8';
import { bodyFontStyle, radii, useTheme } from '../theme';

export interface MessageMarkdownProps {
  text: string;
  embedsSuppressed?: boolean;
  mentionContext?: MentionResolveContext;
  fontSize?: number;
}

type MdBlock =
  | { kind: 'text'; value: string; start: number }
  | { kind: 'code'; value: string; start: number };

type InlineToken =
  | { kind: 'text'; value: string; start: number }
  | { kind: 'code'; value: string; start: number }
  | { kind: 'bold'; value: string; start: number }
  | { kind: 'italic'; value: string; start: number }
  | { kind: 'strike'; value: string; start: number }
  | { kind: 'link'; value: string; hostname: string; start: number }
  | { kind: 'mention'; value: string; start: number };

const EMPTY_MENTION_CONTEXT: MentionResolveContext = {
  members: new Map(),
  displayNames: new Map(),
  roles: new Map(),
};

const MONO_FONT = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

function parseBlocks(input: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  let cursor = 0;
  while (cursor < input.length) {
    const fenceStart = input.indexOf('```', cursor);
    if (fenceStart === -1) {
      const rest = input.slice(cursor);
      if (rest.length > 0) {
        blocks.push({ kind: 'text', value: rest, start: cursor });
      }
      break;
    }
    if (fenceStart > cursor) {
      blocks.push({
        kind: 'text',
        value: input.slice(cursor, fenceStart),
        start: cursor,
      });
    }
    const fenceEnd = input.indexOf('```', fenceStart + 3);
    if (fenceEnd === -1) {
      blocks.push({
        kind: 'text',
        value: input.slice(fenceStart),
        start: fenceStart,
      });
      break;
    }
    let bodyStart = fenceStart + 3;
    const newlineIdx = input.indexOf('\n', bodyStart);
    if (newlineIdx !== -1 && newlineIdx < fenceEnd) {
      bodyStart = newlineIdx + 1;
    }
    const code = input.slice(bodyStart, fenceEnd).replace(/\r?\n$/, '');
    blocks.push({ kind: 'code', value: code, start: fenceStart });
    cursor = fenceEnd + 3;
  }
  return blocks;
}

function parseSafeHttpsUrl(raw: string): { url: string; hostname: string } | null {
  if (raw.length > LINK_PREVIEW_LIMITS.maxUrlLength) {
    return null;
  }
  const parsed = parseStrictUri(raw);
  if (
    parsed?.scheme !== 'https' ||
    !parsed.host ||
    parsed.hasUserinfo
  ) {
    return null;
  }
  if (raw.includes('\\')) {
    return null;
  }
  return { url: raw, hostname: parsed.host.toLowerCase() };
}

function trimUrlTrailingPunctuation(raw: string): { url: string; tail: string } {
  let openParens = 0;
  let closeParens = 0;
  for (const ch of raw) {
    if (ch === '(') openParens += 1;
    else if (ch === ')') closeParens += 1;
  }
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (ch === '.' || ch === ',' || ch === '!' || ch === '?' || ch === ';') {
      end -= 1;
    } else if (ch === ')' && closeParens > openParens) {
      closeParens -= 1;
      end -= 1;
    } else {
      break;
    }
  }
  return { url: raw.slice(0, end), tail: raw.slice(end) };
}

type DelimKind = 'code' | 'bold' | 'italic' | 'strike';

const INLINE_DELIMITERS: ReadonlyArray<{ marker: string; kind: DelimKind }> = [
  { marker: '`', kind: 'code' },
  { marker: '**', kind: 'bold' },
  { marker: '~~', kind: 'strike' },
  { marker: '*', kind: 'italic' },
];

type DelimIndex = Record<DelimKind, number[]> & { newlines: number[] };

/** Single O(n) pass to collect delimiter and newline offsets so matching never rescans suffixes. */
function buildDelimiterIndex(input: string): DelimIndex {
  const idx: DelimIndex = {
    code: [],
    bold: [],
    italic: [],
    strike: [],
    newlines: [],
  };
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '`') idx.code.push(i);
    else if (ch === '\n') idx.newlines.push(i);
    else if (ch === '*') {
      idx.italic.push(i);
      if (input[i + 1] === '*') idx.bold.push(i);
    } else if (ch === '~' && input[i + 1] === '~') {
      idx.strike.push(i);
    }
  }
  return idx;
}

function findFirstAtLeast(sorted: readonly number[], minPos: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (sorted[mid] < minPos) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? sorted[lo] : -1;
}

function tryDelimitedIndexed(
  input: string,
  pos: number,
  marker: string,
  kind: DelimKind,
  index: DelimIndex,
): { token: InlineToken; next: number } | null {
  if (!input.startsWith(marker, pos)) {
    return null;
  }
  const minClose = pos + marker.length;
  const close = findFirstAtLeast(index[kind], minClose);
  if (close === -1 || close === minClose) {
    return null;
  }
  if (kind === 'italic') {
    const nl = findFirstAtLeast(index.newlines, minClose);
    if (nl !== -1 && nl < close) {
      return null;
    }
  }
  const value = input.slice(minClose, close);
  return { token: { kind, value, start: pos }, next: close + marker.length };
}

function tryConsumeDelimiter(
  input: string,
  pos: number,
  index: DelimIndex,
): { token: InlineToken; next: number } | null {
  for (const { marker, kind } of INLINE_DELIMITERS) {
    const hit = tryDelimitedIndexed(input, pos, marker, kind, index);
    if (hit) {
      return hit;
    }
  }
  return null;
}

function tryConsumeHttpsLink(
  input: string,
  pos: number,
): { token: InlineToken; tail: string; next: number } | null {
  if (!input.startsWith('https://', pos)) {
    return null;
  }
  const maxEnd = Math.min(input.length, pos + LINK_PREVIEW_LIMITS.maxUrlLength + 1);
  let end = pos;
  while (end < maxEnd && !/\s/.test(input[end])) {
    end += 1;
  }
  if (end - pos > LINK_PREVIEW_LIMITS.maxUrlLength) {
    return null;
  }
  const { url, tail } = trimUrlTrailingPunctuation(input.slice(pos, end));
  const safe = parseSafeHttpsUrl(url);
  if (!safe) {
    return null;
  }
  return {
    token: { kind: 'link', value: safe.url, hostname: safe.hostname, start: pos },
    tail,
    next: end,
  };
}

function parsePlainWithMentions(
  segment: string,
  baseOffset: number,
  context: MentionResolveContext,
): InlineToken[] {
  const mentions = parseMentions(segment, context);
  if (mentions.length === 0) {
    return [{ kind: 'text', value: segment, start: baseOffset }];
  }
  const tokens: InlineToken[] = [];
  let cursor = 0;
  for (const m of mentions) {
    if (m.start > cursor) {
      tokens.push({
        kind: 'text',
        value: segment.slice(cursor, m.start),
        start: baseOffset + cursor,
      });
    }
    tokens.push({
      kind: 'mention',
      value: m.raw,
      start: baseOffset + m.start,
    });
    cursor = m.end;
  }
  if (cursor < segment.length) {
    tokens.push({
      kind: 'text',
      value: segment.slice(cursor),
      start: baseOffset + cursor,
    });
  }
  return tokens;
}

function tokenizeInline(
  input: string,
  context: MentionResolveContext,
): InlineToken[] {
  const tokens: InlineToken[] = [];
  let plain = '';
  let plainStart = 0;
  let i = 0;

  const flushPlain = () => {
    if (plain.length > 0) {
      tokens.push(...parsePlainWithMentions(plain, plainStart, context));
      plain = '';
    }
  };

  const delimIndex = buildDelimiterIndex(input);
  while (i < input.length) {
    const delimited = tryConsumeDelimiter(input, i, delimIndex);
    if (delimited) {
      flushPlain();
      tokens.push(delimited.token);
      i = delimited.next;
      continue;
    }
    const link = tryConsumeHttpsLink(input, i);
    if (link) {
      flushPlain();
      tokens.push(link.token);
      if (link.tail.length > 0) {
        plainStart = link.next - link.tail.length;
        plain = link.tail;
      }
      i = link.next;
      continue;
    }
    if (plain.length === 0) {
      plainStart = i;
    }
    plain += input[i];
    i += 1;
  }
  flushPlain();
  return tokens;
}

export interface MessageLink {
  readonly url: string;
  readonly hostname: string;
}

/** Every link that `MessageMarkdown` would render for this text, in order. */
export function extractMessageLinks(text: string): MessageLink[] {
  if (!text.includes('https://') || !isRenderableMarkdown(utf8Encode(text))) {
    return [];
  }
  return parseBlocks(text)
    .filter(block => block.kind === 'text')
    .flatMap(block => tokenizeInline(block.value, EMPTY_MENTION_CONTEXT))
    .flatMap(token =>
      token.kind === 'link'
        ? [{ url: token.value, hostname: token.hostname }]
        : [],
    );
}

export function confirmOpenLink(url: string, hostname: string): void {
  Alert.alert('Open external link?', `${hostname}\n${url}`, [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Open',
      onPress: () => {
        Linking.openURL(url).catch(() => {});
      },
    },
  ]);
}

export function MessageMarkdown({
  text,
  embedsSuppressed,
  mentionContext = EMPTY_MENTION_CONTEXT,
  fontSize = 15,
}: Readonly<MessageMarkdownProps>) {
  const theme = useTheme();
  const baseStyle = [bodyFontStyle(fontSize), { color: theme.text }];

  if (!isRenderableMarkdown(utf8Encode(text))) {
    return <Text style={baseStyle}>{text}</Text>;
  }

  const blocks = parseBlocks(text);

  const renderInline = (token: InlineToken): ReactNode => {
    const key = `${token.kind}-${token.start}`;
    switch (token.kind) {
      case 'code':
        return (
          <Text
            key={key}
            style={[
              styles.inlineCode,
              {
                color: theme.text,
                backgroundColor: theme.bgTertiary,
                fontSize: Math.max(12, fontSize - 1),
              },
            ]}
          >
            {token.value}
          </Text>
        );
      case 'bold':
        return (
          <Text key={key} style={styles.bold}>
            {token.value}
          </Text>
        );
      case 'italic':
        return (
          <Text key={key} style={styles.italic}>
            {token.value}
          </Text>
        );
      case 'strike':
        return (
          <Text key={key} style={styles.strike}>
            {token.value}
          </Text>
        );
      case 'mention':
        return (
          <Text
            key={key}
            style={[
              styles.mention,
              { color: theme.accent, backgroundColor: theme.bgActive },
            ]}
          >
            {token.value}
          </Text>
        );
      case 'link': {
        const preview = evaluateMessageLinkPreview({
          message: { embeds_suppressed: embedsSuppressed },
          hostname: token.hostname,
          policy: DEFAULT_LINK_PREVIEW_POLICY,
          isOnDemandUnlocked: false,
        });
        const hint =
          preview.kind === 'suppressed'
            ? 'Opens external browser. Link previews suppressed.'
            : 'Opens external browser after confirmation.';
        return (
          <Text
            key={key}
            accessibilityRole="link"
            accessibilityHint={hint}
            style={[styles.link, { color: theme.linkColor }]}
            onPress={() => confirmOpenLink(token.value, token.hostname)}
          >
            {token.value}
          </Text>
        );
      }
      case 'text':
        return token.value;
    }
  };

  return (
    <View style={styles.blocks}>
      {blocks.map(block => {
        const blockKey = `block-${block.kind}-${block.start}`;
        if (block.kind === 'code') {
          return (
            <View
              key={blockKey}
              style={[
                styles.codeBlock,
                {
                  backgroundColor: theme.bgTertiary,
                  borderColor: theme.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.codeBlockText,
                  { color: theme.text, fontSize: Math.max(12, fontSize - 2) },
                ]}
              >
                {block.value}
              </Text>
            </View>
          );
        }
        const tokens = tokenizeInline(block.value, mentionContext);
        return (
          <Text key={blockKey} style={baseStyle}>
            {tokens.map(tok => renderInline(tok))}
          </Text>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: 4 },
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  inlineCode: {
    fontFamily: MONO_FONT,
    borderRadius: 4,
    paddingHorizontal: 3,
  },
  codeBlock: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  codeBlockText: {
    fontFamily: MONO_FONT,
    lineHeight: 18,
  },
  mention: {
    fontWeight: '700',
    borderRadius: 4,
  },
  link: {
    textDecorationLine: 'underline',
  },
});
