/**
 * Content Reporting API & native RSA-PSS signing orchestrator (#243).
 *
 * Every network method fails closed immediately when
 * `api.isContentReportingSupported() !== true` — zero network requests are
 * made on standalone self-hosted deployments.
 */
import { version as appVersion } from '../../../package.json';
import {
  deleteAttachment,
  type PickedAttachment,
  randomId,
  signRsaPssSha256,
} from '../../ConcordCrypto';
import type { ConcordApi } from '../../core/ConcordApi';
import { e2eeService } from '../../e2ee/e2eeService';
import { bytesToBase64 } from '../../utils/base64url';
import {
  buildCanonicalReportBytes,
  MAX_DESCRIPTION_LEN,
  MAX_SCREENSHOT_BYTES,
  REPORT_CANONICAL_VERSION,
  validateReportEnvelope,
  type DigestRef,
  type MessageEvidenceInput,
  type ReportCategory,
  type ReportContextType,
  type ReportEnvelope,
} from './canonicalReport';
import { sha256HexText, type SnapshottedMessage } from './reportSnapshot';

export const REPORT_SCREENSHOT_ALLOWED_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
] as const;

export type ReportingStatusValue = 'active' | 'timeout' | 'revoked';

export type ReportingStatusResult =
  | { ok: true; status: ReportingStatusValue; timeoutUntil?: string }
  | { ok: false; code: 'reporting_unsupported' | 'unavailable' };

export type UploadReportScreenshotResult =
  | { ok: true; id: string; sha256: string }
  | {
      ok: false;
      code:
        | 'reporting_unsupported'
        | 'reporting_suspended'
        | 'screenshot_quota_exceeded'
        | 'invalid_screenshot'
        | 'request_too_large'
        | 'unavailable';
      timeoutUntil?: string;
    };

export interface SubmitContentReportInput {
  reporterId: string;
  contextType: ReportContextType;
  contextId: string;
  targetUserId?: string;
  category: ReportCategory;
  description: string;
  selectedMessages: ReadonlyArray<SnapshottedMessage>;
  screenshotDigests: ReadonlyArray<DigestRef>;
}

export type SubmitContentReportResult =
  | { ok: true; reportId: string; status: string }
  | {
      ok: false;
      code:
        | 'reporting_unsupported'
        | 'reporting_suspended'
        | 'replayed_nonce'
        | 'invalid_signature'
        | 'request_too_large'
        | 'rate_limited'
        | 'invalid_request'
        | 'unavailable';
      timeoutUntil?: string;
    };

const CLIENT_VERSION_SANITIZE_RE = /[^0-9A-Za-z.+-]/g;

function truncateCodePoints(text: string, maxCodePoints: number): string {
  const codePoints = Array.from(text);
  return codePoints.length <= maxCodePoints
    ? text
    : codePoints.slice(0, maxCodePoints).join('');
}

function sanitizeClientVersion(): string {
  const clean = appVersion.replace(CLIENT_VERSION_SANITIZE_RE, '').slice(0, 32);
  return clean.length > 0 ? clean : '0.0.0';
}

function normalizeErrorBody(data: unknown): {
  error?: string;
  timeout_until?: string;
} {
  if (data !== null && typeof data === 'object') {
    return data as { error?: string; timeout_until?: string };
  }
  return {};
}

async function generateNonceHex(): Promise<string> {
  // Three independent native CSPRNG UUIDv4 values provide >360 bits of entropy;
  // SHA-256 produces a uniform 256-bit (64 lowercase hex) nonce without new bridge code.
  const [a, b, c] = await Promise.all([randomId(), randomId(), randomId()]);
  return sha256HexText(`${a}:${b}:${c}`);
}

async function fetchCurrentKeyVersion(
  api: ConcordApi,
  userId: string,
): Promise<number> {
  const res = await api.e2eeRawRequest(
    'GET',
    `/users/${encodeURIComponent(userId)}/public-key`,
  );
  if (!res.ok || res.data === null || typeof res.data !== 'object') {
    throw new Error('reporting: key-version fetch failed');
  }
  const keyVersion = (res.data as { key_version?: unknown }).key_version;
  if (
    typeof keyVersion !== 'number' ||
    !Number.isSafeInteger(keyVersion) ||
    keyVersion <= 0
  ) {
    throw new Error('reporting: malformed key-version response');
  }
  return keyVersion;
}

export async function getMyReportingStatus(
  api: ConcordApi,
  signal?: AbortSignal,
): Promise<ReportingStatusResult> {
  if (!api.isContentReportingSupported()) {
    return { ok: false, code: 'reporting_unsupported' };
  }
  try {
    const res = await api.e2eeRawRequest('GET', '/reports/me/status', undefined, {
      signal,
    });
    if (!res.ok || res.data === null || typeof res.data !== 'object') {
      return { ok: false, code: 'unavailable' };
    }
    const data = res.data as { status?: unknown; timeout_until?: unknown };
    if (
      data.status === 'active' ||
      data.status === 'timeout' ||
      data.status === 'revoked'
    ) {
      return {
        ok: true,
        status: data.status,
        timeoutUntil:
          typeof data.timeout_until === 'string'
            ? data.timeout_until
            : undefined,
      };
    }
    return { ok: false, code: 'unavailable' };
  } catch {
    return { ok: false, code: 'unavailable' };
  }
}

export async function uploadReportScreenshot(
  api: ConcordApi,
  picked: PickedAttachment,
  signal?: AbortSignal,
): Promise<UploadReportScreenshotResult> {
  if (!api.isContentReportingSupported()) {
    await deleteAttachment(picked.uri).catch(() => {});
    return { ok: false, code: 'reporting_unsupported' };
  }

  const mimeBase = picked.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (
    !(REPORT_SCREENSHOT_ALLOWED_TYPES as ReadonlyArray<string>).includes(
      mimeBase,
    ) ||
    picked.size <= 0 ||
    picked.size > MAX_SCREENSHOT_BYTES
  ) {
    await deleteAttachment(picked.uri).catch(() => {});
    return { ok: false, code: 'invalid_screenshot' };
  }

  const form = new FormData();
  form.append('file', {
    uri: picked.uri,
    name: picked.name || 'screenshot.png',
    type: mimeBase,
  } as unknown as Blob);

  try {
    const res = await api.e2eeRawMultipartRequest('/reports/screenshots', form, {
      signal,
    });
    if (res.ok && res.data !== null && typeof res.data === 'object') {
      const data = res.data as { object_id?: unknown; sha256?: unknown };
      if (
        typeof data.object_id === 'string' &&
        typeof data.sha256 === 'string'
      ) {
        return {
          ok: true,
          id: data.object_id.toLowerCase(),
          sha256: data.sha256.toLowerCase(),
        };
      }
      return { ok: false, code: 'unavailable' };
    }

    const body = normalizeErrorBody(res.data);
    if (res.status === 403 && body.error === 'reporting_suspended') {
      return {
        ok: false,
        code: 'reporting_suspended',
        timeoutUntil:
          typeof body.timeout_until === 'string'
            ? body.timeout_until
            : undefined,
      };
    }
    if (res.status === 429) return { ok: false, code: 'screenshot_quota_exceeded' };
    if (res.status === 413) return { ok: false, code: 'request_too_large' };
    if (res.status === 400) return { ok: false, code: 'invalid_screenshot' };
    return { ok: false, code: 'unavailable' };
  } catch {
    return { ok: false, code: 'unavailable' };
  } finally {
    // Always remove the staged temporary image copy after upload or failure.
    await deleteAttachment(picked.uri).catch(() => {});
  }
}

function buildEnvelope(
  input: SubmitContentReportInput,
  keyVersion: number,
  nonce: string,
): ReportEnvelope {
  const messageDigests: DigestRef[] = input.selectedMessages.map(msg => ({
    id: msg.messageId.toLowerCase(),
    sha256: msg.sha256.toLowerCase(),
  }));
  const screenshotDigests: DigestRef[] = input.screenshotDigests.map(ref => ({
    id: ref.id.toLowerCase(),
    sha256: ref.sha256.toLowerCase(),
  }));
  return {
    canonical_version: REPORT_CANONICAL_VERSION,
    reporter_id: input.reporterId.toLowerCase(),
    context_type: input.contextType,
    context_id: input.contextId.toLowerCase(),
    target_user_id: input.targetUserId
      ? input.targetUserId.toLowerCase()
      : undefined,
    category: input.category,
    nonce,
    timestamp: Math.floor(Date.now() / 1000),
    key_version: keyVersion,
    client_version: sanitizeClientVersion(),
    message_digests: messageDigests.length > 0 ? messageDigests : undefined,
    screenshot_digests:
      screenshotDigests.length > 0 ? screenshotDigests : undefined,
  };
}

function mapSubmitHttpError(
  status: number,
  data: unknown,
): SubmitContentReportResult {
  const body = normalizeErrorBody(data);
  if (status === 403 && body.error === 'reporting_suspended') {
    return {
      ok: false,
      code: 'reporting_suspended',
      timeoutUntil:
        typeof body.timeout_until === 'string' ? body.timeout_until : undefined,
    };
  }
  if (status === 409) return { ok: false, code: 'replayed_nonce' };
  if (status === 401) return { ok: false, code: 'invalid_signature' };
  if (status === 413) return { ok: false, code: 'request_too_large' };
  if (status === 429) return { ok: false, code: 'rate_limited' };
  if (status === 400) return { ok: false, code: 'invalid_request' };
  return { ok: false, code: 'unavailable' };
}

export async function submitContentReport(
  api: ConcordApi,
  input: SubmitContentReportInput,
): Promise<SubmitContentReportResult> {
  if (!api.isContentReportingSupported()) {
    return { ok: false, code: 'reporting_unsupported' };
  }

  const identityHandle = e2eeService.getIdentityHandle();
  if (!identityHandle || !input.reporterId) {
    return { ok: false, code: 'unavailable' };
  }

  const startAuthGeneration = api.authGeneration;
  const startTeardownEpoch = e2eeService.captureTeardownEpoch();
  const isContextStillCurrent = () =>
    api.authGeneration === startAuthGeneration &&
    !e2eeService.wasTornDownSince(startTeardownEpoch) &&
    e2eeService.getIdentityHandle() === identityHandle &&
    api.isContentReportingSupported();

  let keyVersion: number;
  let nonce: string;
  try {
    [keyVersion, nonce] = await Promise.all([
      fetchCurrentKeyVersion(api, input.reporterId),
      generateNonceHex(),
    ]);
  } catch {
    return { ok: false, code: 'unavailable' };
  }

  if (!isContextStillCurrent()) {
    return { ok: false, code: 'unavailable' };
  }

  const envelope = buildEnvelope(input, keyVersion, nonce);
  let canonicalBytes: Uint8Array;
  try {
    validateReportEnvelope(envelope);
    canonicalBytes = buildCanonicalReportBytes(envelope);
  } catch {
    return { ok: false, code: 'invalid_request' };
  }

  let signature: string;
  try {
    signature = await signRsaPssSha256(
      identityHandle,
      bytesToBase64(canonicalBytes),
    );
  } catch {
    return { ok: false, code: 'unavailable' };
  }

  if (!isContextStillCurrent()) {
    return { ok: false, code: 'unavailable' };
  }

  const messages: MessageEvidenceInput[] = input.selectedMessages.map(msg => ({
    message_id: msg.messageId.toLowerCase(),
    author_id: msg.authorId.toLowerCase(),
    created_at: msg.createdAt,
    key_version: msg.keyVersion,
    plaintext: msg.plaintext,
  }));

  const payload = {
    envelope,
    signature,
    description: truncateCodePoints(input.description, MAX_DESCRIPTION_LEN),
    ...(messages.length > 0 ? { messages } : {}),
  };

  try {
    // Non-authoritative: a 401 `invalid_signature` must never refresh or tear down chat/voice.
    const res = await api.e2eeRawRequest('POST', '/reports', payload, {
      refreshOn401: false,
    });
    if (!res.ok) {
      return mapSubmitHttpError(res.status, res.data);
    }
    const data =
      res.data !== null && typeof res.data === 'object'
        ? (res.data as { report_id?: unknown; status?: unknown })
        : {};
    return {
      ok: true,
      reportId: typeof data.report_id === 'string' ? data.report_id : '',
      status: typeof data.status === 'string' ? data.status : 'submitted',
    };
  } catch {
    return { ok: false, code: 'unavailable' };
  }
}
