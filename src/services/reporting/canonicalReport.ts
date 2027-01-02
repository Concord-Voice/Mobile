/**
 * Pure canonical wire contract for `report/v1` and `msg-digest/v1` (#243).
 *
 * Byte-for-byte mirror of the server's `reportcontract/canonical.go` and
 * `Desktop`'s `canonicalReport.ts`. Uses pure-TS `utf8Encode` for React Native
 * Hermes portability (zero `TextEncoder` or `crypto.subtle` dependency).
 */
import { utf8Encode } from '../../utils/utf8';

export const REPORT_CANONICAL_VERSION = 1;
export const MAX_MESSAGE_DIGESTS = 50;
export const MAX_SCREENSHOT_DIGESTS = 4;
export const MAX_DESCRIPTION_LEN = 4000;
export const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
export const COMMUNITY_POLICY_URL = 'https://concordvoice.com/community-policy';

export const REPORT_CONTEXT_TYPES = ['channel', 'dm', 'user', 'server'] as const;
export type ReportContextType = (typeof REPORT_CONTEXT_TYPES)[number];

export const REPORT_CATEGORIES = [
  'nsfw_labeling_failure',
  'csam',
  'child_exploitation_grooming',
  'non_consensual_intimate_imagery',
  'human_trafficking',
  'terrorism_violent_extremism',
  'credible_threat_violence',
  'illegal_services_markets',
  'harassment',
  'hate_speech',
  'doxxing',
  'impersonation',
  'spam_automation',
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export interface ReportCategoryOption {
  value: ReportCategory;
  label: string;
  description: string;
}

export interface ReportCategoryGroup {
  id: 'nsfw' | 'prohibited' | 'policy';
  label: string;
  options: ReadonlyArray<ReportCategoryOption>;
}

export const REPORT_CATEGORY_GROUPS: ReadonlyArray<ReportCategoryGroup> = [
  {
    id: 'nsfw',
    label: 'NSFW Labeling Failure',
    options: [
      {
        value: 'nsfw_labeling_failure',
        label: 'Unlabeled NSFW channel or server',
        description: 'Adult or explicit content shared without an NSFW label.',
      },
    ],
  },
  {
    id: 'prohibited',
    label: 'Zero-Tolerance Prohibited Content',
    options: [
      {
        value: 'csam',
        label: 'Child sexual abuse material (CSAM)',
        description: 'Any suspected CSAM or depiction of minors in sexual contexts.',
      },
      {
        value: 'child_exploitation_grooming',
        label: 'Child exploitation or grooming',
        description: 'Solicitation, grooming, or exploitation of minors.',
      },
      {
        value: 'non_consensual_intimate_imagery',
        label: 'Non-consensual intimate imagery',
        description: 'Intimate media shared without the depicted person’s consent.',
      },
      {
        value: 'human_trafficking',
        label: 'Human trafficking',
        description: 'Coercion, forced labor, or trafficking facilitation.',
      },
      {
        value: 'terrorism_violent_extremism',
        label: 'Terrorism or violent extremism',
        description: 'Promotion, recruitment, or material support for extremist violence.',
      },
      {
        value: 'credible_threat_violence',
        label: 'Credible threat of violence',
        description: 'Specific, credible threats of physical harm.',
      },
      {
        value: 'illegal_services_markets',
        label: 'Illegal services or markets',
        description: 'Sale or facilitation of severely illegal goods or services.',
      },
    ],
  },
  {
    id: 'policy',
    label: 'Community Policy Violations',
    options: [
      {
        value: 'harassment',
        label: 'Harassment or targeted abuse',
        description: 'Repeated unwanted contact, bullying, or intimidation.',
      },
      {
        value: 'hate_speech',
        label: 'Hate speech',
        description: 'Attacks or dehumanization based on protected characteristics.',
      },
      {
        value: 'doxxing',
        label: 'Doxxing / private personal info',
        description: 'Sharing someone’s private identifying details without consent.',
      },
      {
        value: 'impersonation',
        label: 'Impersonation',
        description: 'Deceptively posing as another person, server, or Concord staff.',
      },
      {
        value: 'spam_automation',
        label: 'Unsolicited spam or automation',
        description: 'Automated flooding, scams, or unsolicited bulk messages.',
      },
    ],
  },
];

export interface DigestRef {
  id: string;
  sha256: string;
}

export interface MessageEvidenceInput {
  message_id: string;
  author_id: string;
  created_at: string;
  key_version: number;
  plaintext: string;
}

export interface ReportEnvelope {
  canonical_version: number;
  reporter_id: string;
  context_type: ReportContextType;
  context_id: string;
  target_user_id?: string;
  category: ReportCategory;
  nonce: string;
  timestamp: number;
  key_version: number;
  client_version: string;
  message_digests?: ReadonlyArray<DigestRef>;
  screenshot_digests?: ReadonlyArray<DigestRef>;
}

const LOWER_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const CLIENT_VERSION_RE = /^[0-9A-Za-z.+-]{1,32}$/;
const CREATED_AT_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const CONTEXT_TYPE_SET: ReadonlySet<string> = new Set(REPORT_CONTEXT_TYPES);
const CATEGORY_SET: ReadonlySet<string> = new Set(REPORT_CATEGORIES);

function isLowerUuid(value: string): boolean {
  return LOWER_UUID_RE.test(value);
}

/**
 * Normalize an ISO/RFC3339 timestamp string into strict `YYYY-MM-DDTHH:MM:SSZ`
 * UTC format matching Go's `reportcontract.CreatedAtLayout`.
 */
export function formatCreatedAtUtc(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('invalid created_at');
  }
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function validateMessageEvidence(ev: MessageEvidenceInput): void {
  if (!isLowerUuid(ev.message_id)) {
    throw new Error('invalid message_id');
  }
  if (!isLowerUuid(ev.author_id)) {
    throw new Error('invalid author_id');
  }
  if (!CREATED_AT_UTC_RE.test(ev.created_at)) {
    throw new Error('invalid created_at');
  }
  const parsed = new Date(ev.created_at);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().replace(/\.\d{3}Z$/, 'Z') !== ev.created_at
  ) {
    throw new Error('invalid created_at');
  }
  if (!Number.isSafeInteger(ev.key_version) || ev.key_version <= 0) {
    throw new Error('invalid key_version');
  }
  if (typeof ev.plaintext !== 'string') {
    throw new TypeError('invalid plaintext');
  }
}

/**
 * Build the exact UTF-8 canonical string for `msg-digest/v1` (no trailing newline):
 * `msg-digest/v1\n<message_id>\n<author_id>\n<created_at>\n<key_version>\n<sha256_hex(utf8_plaintext)>`
 */
export async function buildCanonicalMessageDigestText(
  ev: MessageEvidenceInput,
  sha256HexText: (utf8Text: string) => Promise<string>,
): Promise<string> {
  validateMessageEvidence(ev);
  const plaintextHash = await sha256HexText(ev.plaintext);
  return [
    'msg-digest/v1',
    ev.message_id,
    ev.author_id,
    ev.created_at,
    String(ev.key_version),
    plaintextHash,
  ].join('\n');
}

/** Compute the lowercase 64-hex SHA-256 digest of a `msg-digest/v1` record. */
export async function computeMessageDigest(
  ev: MessageEvidenceInput,
  sha256HexText: (utf8Text: string) => Promise<string>,
): Promise<string> {
  const canonicalText = await buildCanonicalMessageDigestText(ev, sha256HexText);
  return sha256HexText(canonicalText);
}

function validateDigestList(
  refs: ReadonlyArray<DigestRef> | undefined,
  maxCount: number,
): void {
  if (!refs) return;
  if (refs.length > maxCount) {
    throw new Error('invalid digest list');
  }
  const seen = new Set<string>();
  for (const ref of refs) {
    if (!isLowerUuid(ref.id) || !HEX64_RE.test(ref.sha256)) {
      throw new Error('invalid digest list');
    }
    if (seen.has(ref.id)) {
      throw new Error('invalid digest list');
    }
    seen.add(ref.id);
  }
}

export function validateReportEnvelope(env: ReportEnvelope): void {
  if (env.canonical_version !== REPORT_CANONICAL_VERSION) {
    throw new Error('unsupported canonical_version');
  }
  if (!isLowerUuid(env.reporter_id)) {
    throw new Error('invalid reporter_id');
  }
  if (!CONTEXT_TYPE_SET.has(env.context_type)) {
    throw new Error('invalid context_type');
  }
  if (!isLowerUuid(env.context_id)) {
    throw new Error('invalid context_id');
  }
  if (
    env.target_user_id !== undefined &&
    env.target_user_id !== '' &&
    !isLowerUuid(env.target_user_id)
  ) {
    throw new Error('invalid target_user_id');
  }
  if (!CATEGORY_SET.has(env.category)) {
    throw new Error('invalid category');
  }
  if (!HEX64_RE.test(env.nonce)) {
    throw new Error('invalid nonce');
  }
  if (!Number.isSafeInteger(env.timestamp) || env.timestamp <= 0) {
    throw new Error('invalid timestamp');
  }
  if (!Number.isSafeInteger(env.key_version) || env.key_version <= 0) {
    throw new Error('invalid key_version');
  }
  if (!CLIENT_VERSION_RE.test(env.client_version)) {
    throw new Error('invalid client_version');
  }
  validateDigestList(env.message_digests, MAX_MESSAGE_DIGESTS);
  validateDigestList(env.screenshot_digests, MAX_SCREENSHOT_DIGESTS);
}

function formatSortedDigests(refs: ReadonlyArray<DigestRef> | undefined): string {
  if (!refs || refs.length === 0) {
    return 'none';
  }
  const sorted = [...refs].sort((a, b) => {
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
  return sorted.map(ref => `${ref.id}:${ref.sha256}`).join(',');
}

/**
 * Validate `env` and construct the fixed-field ASCII `\n`-joined `report/v1`
 * signing bytes with no trailing newline. Never mutates caller arrays.
 */
export function buildCanonicalReportBytes(env: ReportEnvelope): Uint8Array {
  validateReportEnvelope(env);
  const target =
    env.target_user_id && env.target_user_id.length > 0
      ? env.target_user_id
      : 'none';
  const canonical = [
    'report/v1',
    `canonical_version=${env.canonical_version}`,
    `reporter_id=${env.reporter_id}`,
    `context_type=${env.context_type}`,
    `context_id=${env.context_id}`,
    `target_user_id=${target}`,
    `category=${env.category}`,
    `nonce=${env.nonce}`,
    `timestamp=${env.timestamp}`,
    `key_version=${env.key_version}`,
    `client_version=${env.client_version}`,
    `message_digests=${formatSortedDigests(env.message_digests)}`,
    `screenshot_digests=${formatSortedDigests(env.screenshot_digests)}`,
  ].join('\n');
  return utf8Encode(canonical);
}
