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
import { DEFAULT_LINK_PREVIEW_POLICY } from '../../utils/linkPreview';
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
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string };

type InlineToken =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'bold'; value: string }
  | { kind: 'italic'; value: string }
  | { kind: 'strike'; value: string }
  | { kind: 'link'; value: string; hostname: string }
  | { kind: 'mention'; value: string };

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
        blocks.push({ kind: 'text', value: rest });
      }
      break;
    }
    if (fenceStart > cursor) {
      blocks.push({ kind: 'text', value: input.slice(cursor, fenceStart) });
    }
    const fenceEnd = input.indexOf('```', fenceStart + 3);
    if (fenceEnd === -1) {
      blocks.push({ kind: 'text', value: input.slice(fenceStart) });
      break;
    }
    let bodyStart = fenceStart + 3;
    const newlineIdx = input.indexOf('\n', bodyStart);
    if (newlineIdx !== -1 && newlineIdx < fenceEnd) {
      bodyStart = newlineIdx + 1;
    }
    const code = input.slice(bodyStart, fenceEnd).replace(/\n$/, '');
    blocks.push({ kind: 'code', value: code });
    cursor = fenceEnd + 3;
  }
  return blocks;
}

function parseSafeHttpsUrl(raw: string): { url: string; hostname: string } | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || !parsed.hostname) {
      return null;
    }
    return { url: parsed.toString(), hostname: parsed.hostname.toLowerCase() };
  } catch {
    return null;
  }
}

function trimUrlTrailingPunctuation(raw: string): { url: string; tail: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (ch === '.' || ch === ',' || ch === '!' || ch === '?' || ch === ';' || ch === ')') {
      end -= 1;
    } else {
      break;
    }
  }
  return { url: raw.slice(0, end), tail: raw.slice(end) };
}

function tryDelimited(
  input: string,
  pos: number,
  marker: string,
  kind: 'code' | 'bold' | 'italic' | 'strike',
): { token: InlineToken; next: number } | null {
  if (!input.startsWith(marker, pos)) {
    return null;
  }
  const close = input.indexOf(marker, pos + marker.length);
  if (close === -1 || close === pos + marker.length) {
    return null;
  }
  const value = input.slice(pos + marker.length, close);
  if (kind === 'italic' && value.includes('\n')) {
    return null;
  }
  return { token: { kind, value }, next: close + marker.length };
}

function parsePlainWithMentions(
  segment: string,
  context: MentionResolveContext,
): InlineToken[] {
  const mentions = parseMentions(segment, context);
  if (mentions.length === 0) {
    return [{ kind: 'text', value: segment }];
  }
  const tokens: InlineToken[] = [];
  let cursor = 0;
  for (const m of mentions) {
    if (m.start > cursor) {
      tokens.push({ kind: 'text', value: segment.slice(cursor, m.start) });
    }
    tokens.push({ kind: 'mention', value: m.raw });
    cursor = m.end;
  }
  if (cursor < segment.length) {
    tokens.push({ kind: 'text', value: segment.slice(cursor) });
  }
  return tokens;
}

function tokenizeInline(
  input: string,
  context: MentionResolveContext,
): InlineToken[] {
  const tokens: InlineToken[] = [];
  let plain = '';
  let i = 0;

  const flushPlain = () => {
    if (plain.length > 0) {
      tokens.push(...parsePlainWithMentions(plain, context));
      plain = '';
    }
  };

  while (i < input.length) {
    const ch = input[i];
    if (ch === '`') {
      const hit = tryDelimited(input, i, '`', 'code');
      if (hit) {
        flushPlain();
        tokens.push(hit.token);
        i = hit.next;
        continue;
      }
    }
    if (ch === '*' && input[i + 1] === '*') {
      const hit = tryDelimited(input, i, '**', 'bold');
      if (hit) {
        flushPlain();
        tokens.push(hit.token);
        i = hit.next;
        continue;
      }
    }
    if (ch === '~' && input[i + 1] === '~') {
      const hit = tryDelimited(input, i, '~~', 'strike');
      if (hit) {
        flushPlain();
        tokens.push(hit.token);
        i = hit.next;
        continue;
      }
    }
    if (ch === '*') {
      const hit = tryDelimited(input, i, '*', 'italic');
      if (hit) {
        flushPlain();
        tokens.push(hit.token);
        i = hit.next;
        continue;
      }
    }
    if (input.startsWith('https://', i)) {
      let end = i;
      while (end < input.length && !/\s/.test(input[end])) {
        end += 1;
      }
      const { url, tail } = trimUrlTrailingPunctuation(input.slice(i, end));
      const safe = parseSafeHttpsUrl(url);
      if (safe) {
        flushPlain();
        tokens.push({ kind: 'link', value: safe.url, hostname: safe.hostname });
        if (tail.length > 0) {
          plain += tail;
        }
        i = end;
        continue;
      }
    }
    plain += ch;
    i += 1;
  }
  flushPlain();
  return tokens;
}

function confirmOpenLink(url: string): void {
  Alert.alert('Open external link?', url, [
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

  const renderInline = (token: InlineToken, idx: number): ReactNode => {
    switch (token.kind) {
      case 'code':
        return (
          <Text
            key={idx}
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
          <Text key={idx} style={styles.bold}>
            {token.value}
          </Text>
        );
      case 'italic':
        return (
          <Text key={idx} style={styles.italic}>
            {token.value}
          </Text>
        );
      case 'strike':
        return (
          <Text key={idx} style={styles.strike}>
            {token.value}
          </Text>
        );
      case 'mention':
        return (
          <Text
            key={idx}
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
            key={idx}
            accessibilityRole="link"
            accessibilityHint={hint}
            style={[styles.link, { color: theme.linkColor }]}
            onPress={() => confirmOpenLink(token.value)}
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
      {blocks.map((block, bIdx) => {
        if (block.kind === 'code') {
          return (
            <View
              key={bIdx}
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
          <Text key={bIdx} style={baseStyle}>
            {tokens.map((tok, tIdx) => renderInline(tok, tIdx))}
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
