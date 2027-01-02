import fixture from './fixtures/report-canonical-v1.json';
import { base64ToBytes } from '../utils/base64url';
import {
  buildCanonicalMessageDigestText,
  buildCanonicalReportBytes,
  computeMessageDigest,
  formatCreatedAtUtc,
  REPORT_CATEGORIES,
  REPORT_CATEGORY_GROUPS,
  validateMessageEvidence,
  validateReportEnvelope,
  type MessageEvidenceInput,
  type ReportEnvelope,
} from '../services/reporting/canonicalReport';
import { utf8Decode } from '../utils/utf8';

const nodeCrypto = require('node:crypto') as {
  createHash: (alg: string) => {
    update: (data: string, enc: string) => { digest: (enc: string) => string };
  };
  createPublicKey: (input: { key: Uint8Array; format: string; type: string }) => unknown;
  constants: { RSA_PKCS1_PSS_PADDING: number };
  verify: (
    alg: string,
    data: Uint8Array,
    opts: { key: unknown; padding: number; saltLength: number },
    sig: Uint8Array,
  ) => boolean;
};

async function nodeSha256Hex(text: string): Promise<string> {
  return nodeCrypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('canonicalReport (report/v1 & msg-digest/v1)', () => {
  it('matches the cross-implementation byte-parity fixture exactly', async () => {
    const ev = fixture.message_evidence as MessageEvidenceInput;
    const msgCanonical = await buildCanonicalMessageDigestText(ev, nodeSha256Hex);
    expect(msgCanonical).toBe(fixture.message_canonical_utf8);

    const msgDigest = await computeMessageDigest(ev, nodeSha256Hex);
    expect(msgDigest).toBe(fixture.message_digest_sha256);

    const env = fixture.envelope as ReportEnvelope;
    const canonicalBytes = buildCanonicalReportBytes(env);
    expect(utf8Decode(canonicalBytes)).toBe(fixture.canonical_utf8);

    const spki = base64ToBytes(fixture.public_key_spki_b64);
    const sig = base64ToBytes(fixture.signature_b64);
    const pubKey = nodeCrypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
    const ok = nodeCrypto.verify(
      'sha256',
      canonicalBytes,
      {
        key: pubKey,
        padding: nodeCrypto.constants.RSA_PKCS1_PSS_PADDING,
        saltLength: 32,
      },
      sig,
    );
    expect(ok).toBe(true);
  });

  it('sorts message and screenshot digests by UUID without mutating caller arrays', () => {
    const env: ReportEnvelope = {
      ...(fixture.envelope as ReportEnvelope),
      message_digests: [
        { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', sha256: '2'.repeat(64) },
        { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', sha256: '1'.repeat(64) },
      ],
      screenshot_digests: undefined,
      target_user_id: undefined,
    };
    const origFirst = env.message_digests![0].id;
    const decoded = utf8Decode(buildCanonicalReportBytes(env));
    expect(env.message_digests![0].id).toBe(origFirst);
    expect(decoded).toContain('target_user_id=none');
    expect(decoded).toContain(
      `message_digests=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:${'1'.repeat(64)},bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:${'2'.repeat(64)}`,
    );
    expect(decoded).toContain('screenshot_digests=none');
  });

  it('covers all 13 categories across the 3 UI groups', () => {
    const flat = REPORT_CATEGORY_GROUPS.flatMap(g => g.options.map(o => o.value));
    expect(new Set(flat)).toEqual(new Set(REPORT_CATEGORIES));
    expect(flat).toHaveLength(13);
  });

  it('formats timestamps to UTC seconds and rejects malformed evidence/envelopes', () => {
    expect(formatCreatedAtUtc('2026-12-29T12:00:00.999Z')).toBe('2026-12-29T12:00:00Z');
    expect(() => formatCreatedAtUtc('not-a-date')).toThrow(TypeError);

    expect(() =>
      validateMessageEvidence({
        ...(fixture.message_evidence as MessageEvidenceInput),
        message_id: 'BAD',
      }),
    ).toThrow('invalid message_id');
    expect(() =>
      validateMessageEvidence({
        ...(fixture.message_evidence as MessageEvidenceInput),
        created_at: '2026-12-29T12:00:00.5Z',
      }),
    ).toThrow('invalid created_at');
    expect(() =>
      validateMessageEvidence({
        ...(fixture.message_evidence as MessageEvidenceInput),
        key_version: 0,
      }),
    ).toThrow('invalid key_version');

    const base = fixture.envelope as ReportEnvelope;
    expect(() => validateReportEnvelope({ ...base, canonical_version: 2 })).toThrow();
    expect(() => validateReportEnvelope({ ...base, nonce: 'xyz' })).toThrow();
    expect(() =>
      validateReportEnvelope({
        ...base,
        message_digests: [
          { id: '33333333-3333-4333-8333-333333333333', sha256: 'a'.repeat(64) },
          { id: '33333333-3333-4333-8333-333333333333', sha256: 'b'.repeat(64) },
        ],
      }),
    ).toThrow('invalid digest list');
  });
});
