/**
 * Account-Key Authority v1 cross-language parity verification (Mobile side).
 * Runs all 573 pinned Desktop vectors from docs/design/account-key-authority-vectors.json
 * against Mobile's Hermes-safe pure-TS port using webCryptoAuthorityBackend.
 */
declare const require: (id: string) => any;
declare const __dirname: string;
declare const Buffer: {
  from(input: string, encoding: string): Uint8Array;
};

const { readFileSync } = require('node:fs') as {
  readFileSync(path: string, encoding: string): string;
};
const { resolve } = require('node:path') as {
  resolve(...paths: string[]): string;
};
const { webcrypto } = require('node:crypto') as {
  webcrypto: {
    subtle: {
      importKey(
        format: string,
        keyData: unknown,
        alg: Record<string, unknown>,
        extractable: boolean,
        usages: string[],
      ): Promise<unknown>;
      exportKey(
        format: string,
        key: unknown,
      ): Promise<Record<string, unknown>>;
    };
  };
};
import { setAuthorityCryptoBackend } from '../authority/backend';
import { b64d, b64e, equalBytes, fromHex, toHex } from '../authority/bytes';
import {
  decode,
  encode,
  LAYOUTS,
  Malformed,
  type Values,
} from '../authority/codec';
import * as prim from '../authority/primitives';
import { STATE_REASONS, verifyBundle, verifyChain } from '../authority/chain';
import {
  chainHeadBytes,
  deviceHeadBytes,
  headFits,
  parseChainHead,
  parseDeviceHead,
} from '../authority/heads';
import { verifyDeviceLedger } from '../authority/ledger';
import { verifyDeviceWrap } from '../authority/wrap';
import { decodeAs } from '../authority/messages';
import { applyDeviceOp, normalizeDeviceSet } from '../authority/devicerules';
import {
  checkRelayRecover,
  recoveryBindForKind,
} from '../authority/patterns';
import { intentForOp } from '../authority/post';
import { REASONS, verdictOf } from '../authority/reason';
import type { AccountMemory, Use } from '../authority/status';
import {
  maxHW,
  newTrust,
  type HighWater,
  type Trust,
} from '../authority/trust';
import { webCryptoAuthorityBackend } from '../authority/webcryptoBackend';

const gCrypto = globalThis as unknown as {
  crypto?: typeof webcrypto;
};
if (!gCrypto.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', {
    value: webcrypto,
    configurable: true,
  });
}

const VECTORS_SHA384 =
  'b9fe7a790486e1266fc54658209716340a404ee1a02cb363259804d41f484863b06c1d350754036a32370c55db43974f';
const HEADER_LINE =
  /^\{"generator_sha384":"[0-9a-f]{96}","vectors_sha384":"[0-9a-f]{96}","vectors":\[$/;
const VECTORS_PATH = resolve(
  __dirname,
  '../../docs/design/account-key-authority-vectors.json',
);

type Json = Record<string, any>;
type Vec = {
  name: string;
  type: string;
  bytes_b64?: string;
  input?: Json;
  expect: Json;
} & Json;

const text = readFileSync(VECTORS_PATH, 'utf8');
const file = JSON.parse(text);
const vectors: Vec[] = file.vectors;
const ok = (v: Vec): boolean => v.expect.reason === 'ok';

const VERDICT: Record<string, string> = Object.fromEntries([
  ...['ok', 'ok_accepted_pin'].map(r => [r, 'ok']),
  ...[
    'network',
    'status_stale_tau',
    'superseded_uncovered',
    'status_expired',
    'chain_behind',
    'delegation_unknown',
    'device_behind',
    'device_status_stale',
  ].map(r => [r, 'transient']),
  ...[
    'suspended',
    'disputed',
    'held',
    'erased',
    'pending_erase',
    'root_revoked',
    'pending_from_active',
    'pending_from_suspended',
    'pending_from_absent',
    'pin_revoked',
    'fork',
    'hypothesis_conflict',
    'field_mismatch',
    'anb_mismatch',
    'issued_bounds',
    'pin_changed',
    'malformed',
    'bad_signature',
    'cak_unlisted',
    'transition_invalid',
    'chain_gap',
    'head_mismatch',
    'status_future',
    'absent_unpinned',
    'absent_after_cutover',
    'absent_after_enrolled',
    'delegation_window',
    'out_of_scope',
    'status_superseded',
    'realm_mismatch',
    'device_status_mismatch',
    'device_gap',
    'device_fork',
    'device_rule',
    'wrap_invalid',
  ].map(r => [r, 'withhold']),
  ['trust_halt', 'halt'],
  ['sender_side', 'refuse-op'],
]);

const A2_TYPES = [
  'chain',
  'bundle-verify',
  'device-ledger',
  'device-wrap-open',
  'apply-device-op',
  'normalize',
  'pattern',
  'for-op',
  'p1',
];

async function settles(p: Promise<unknown>): Promise<boolean> {
  try {
    await p;
    return true;
  } catch (e) {
    if (!(e instanceof Malformed)) throw e;
    return false;
  }
}

const PRIM: Record<string, (v: Vec) => Promise<void>> = {
  'p384-point': async v => {
    const pt = b64d(v.input!.point_b64);
    let valid = false;
    if (pt.length === 97 && pt[0] === 0x04) {
      try {
        await gCrypto.crypto!.subtle.importKey(
          'raw',
          new Uint8Array(pt),
          { name: 'ECDSA', namedCurve: 'P-384' },
          true,
          ['verify'],
        );
        valid = true;
      } catch {
        valid = false;
      }
    }
    expect(valid).toBe(ok(v));
  },
  'p384-sig': async v => {
    expect(
      await prim.verifyP384(
        b64d(v.input!.point_b64),
        b64d(v.input!.msg_b64),
        b64d(v.input!.sig_b64),
      ),
    ).toBe(ok(v));
  },
  'pss-sig': async v => {
    expect(
      await prim.verifyLegacyPSS(
        b64d(v.input!.spki_b64),
        b64d(v.input!.msg_b64),
        b64d(v.input!.sig_b64),
      ),
    ).toBe(ok(v));
  },
  'ek-spki': async v => {
    expect(
      await settles(prim.checkEkSpkiWebCrypto(b64d(v.input!.spki_b64))),
    ).toBe(ok(v));
    expect(
      await settles(
        (async () => prim.checkEkSpkiTemplate(b64d(v.input!.spki_b64)))(),
      ),
    ).toBe(ok(v));
  },
  'device-id': async v => {
    expect(await prim.deviceId(b64d(v.input!.dsk_b64))).toBe(
      v.expect.device_id,
    );
  },
  'safety-number': async v => {
    expect(
      await prim.safetyNumber(
        v.input!.account_id,
        b64d(v.input!.pin_digest_b64),
      ),
    ).toBe(v.expect.safety_number);
  },
  'age-claim-v2': async v => {
    const t = prim.ageClaimV2Bytes(v.input as prim.AgeClaimV2);
    expect(t ? b64e(t) : null).toBe(ok(v) ? v.expect.text_b64 : null);
  },
  'session-bind-v1': async v => {
    const t = prim.sessionBindBytes(v.input as prim.SessionBind);
    expect(t ? b64e(t) : null).toBe(ok(v) ? v.expect.text_b64 : null);
  },
  'credential-epoch-digest': async v => {
    const d = await prim.credentialEpochDigest(
      v.input!.epoch_valid ? v.input!.epoch : null,
    );
    expect(d ? b64e(d) : '').toBe(v.expect.digest_b64);
  },
  'population-digest': async v => {
    const recs = v.input!.records.map((r: Json) => ({
      account_id: r.account_id,
      legacy_ek_digest: b64d(r.legacy_ek_digest_b64),
    }));
    if (!ok(v)) {
      expect(await settles(prim.populationDigest(recs))).toBe(false);
      return;
    }
    expect(b64e(await prim.populationDigest(recs))).toBe(v.expect.digest_b64);
  },
  'tls-pin': async v => {
    expect(b64e(await prim.tlsPin(b64d(v.input!.point_b64)))).toBe(
      v.expect.digest_b64,
    );
  },
  'layout-fields': async v => {
    const fields = LAYOUTS[v.input!.layout as string];
    expect(fields).toBeDefined();
    expect(fields.map(([name]) => name)).toEqual(v.input!.fields);
  },
  'device-head': async v => {
    const dh = b64d(v.bytes_b64!);
    const ch = b64d(v.input!.chain_head_b64);
    expect(await settles(decode('chain-head', ch))).toBe(true);
    let head: Values | undefined;
    let paired = false;
    try {
      head = await decode('device-head', dh);
      paired = equalBytes(
        head.chain_head_digest as Uint8Array,
        await prim.sha384(ch),
      );
    } catch (e) {
      if (!(e instanceof Malformed)) throw e;
    }
    expect(paired).toBe(ok(v));
    if (ok(v)) {
      expect(b64e(encode('device-head', head!))).toBe(v.expect.reencoded_b64);
    }
  },
};

async function decodes(tag: string, s?: string): Promise<Values | null> {
  if (!s) return null;
  const bytes = b64d(s);
  const values = await decode(tag, bytes);
  expect(equalBytes(encode(tag, values), bytes)).toBe(true);
  return values;
}

async function bundleParts(s: string): Promise<void> {
  const v = (await decodes('bundle', s))!;
  for (const [n, t] of [
    ['intent', 'intent'],
    ['result', 'result'],
    ['cp_authz', 'cp-authz'],
    ['ek_binding', 'ek-binding'],
    ['recovery_bind', 'recovery-bind'],
    ['held_status', 'signed'],
  ] as const) {
    const part = v[n] as Uint8Array;
    if (part.length) await decodes(t, b64e(part));
  }
}

async function deviceBundleParts(s: string): Promise<void> {
  const v = (await decodes('device-bundle', s))!;
  for (const [n, t] of [
    ['device_intent', 'device-intent'],
    ['recovery_bind', 'recovery-bind'],
    ['cp_authz', 'cp-authz'],
    ['device_result', 'device-result'],
  ] as const) {
    const part = v[n] as Uint8Array;
    if (part.length) await decodes(t, b64e(part));
  }
}

const A2_HANDLERS: Record<string, (v: Vec) => Promise<void>> = {};
const PRIMARY_TAG: Record<string, string> = {
  chain: 'signed',
  'device-ledger': 'signed',
  'device-wrap-open': 'device-wrap',
  'apply-device-op': 'device-set',
  normalize: 'device-set',
};
const P1_TAG: Record<string, string> = { status: 'signed' };

async function verificationVector(v: Vec): Promise<void> {
  expect(VERDICT[v.expect.reason]).toBeDefined();
  expect(v.expect.verdict).toBe(VERDICT[v.expect.reason]);
  await decodes('chain-head', v.expect.head_b64);
  await decodes('device-set', v.expect.set_b64);
  if (v.expect.device_head_b64) {
    await decodes('device-head', v.expect.device_head_b64);
  }
  if (v.expect.reason === 'malformed') return;
  await decodes('anchors', v.anchors);
  for (const s of v.trust ?? []) await decodes('signed', s);
  await decodes('chain-head', v.prev_head);
  for (const s of v.bundles ?? []) await bundleParts(s);
  await decodes('signed', v.fix);
  for (const s of v.device_bundles ?? []) await deviceBundleParts(s);
  await decodes('signed', v.device_status);
  if (v.prev_device_head) {
    const dh = (await decodes('device-head', v.prev_device_head))!;
    expect(
      equalBytes(
        dh.chain_head_digest as Uint8Array,
        await prim.sha384(b64d(v.prev_head)),
      ),
    ).toBe(true);
  }
  if (v.input?.bind_b64) await decodes('recovery-bind', v.input.bind_b64);
  if (v.input?.new_dev) await prim.parseDev(v.input.new_dev);
  const okish =
    v.expect.reason === 'ok' || v.expect.reason === 'ok_accepted_pin';
  if (
    !v.bytes_b64 ||
    (!okish && ['device-wrap-open', 'pattern', 'for-op'].includes(v.type))
  ) {
    return;
  }
  if (v.type === 'bundle-verify') return bundleParts(v.bytes_b64);
  if (v.type === 'p1') {
    await decodes(P1_TAG[v.input!.mode], v.bytes_b64);
    await decodes(P1_TAG[v.input!.mode], v.input!.other_b64);
    return;
  }
  await decodes(PRIMARY_TAG[v.type] ?? v.input!.tag, v.bytes_b64);
}

for (const t of A2_TYPES) PRIM[t] = A2_HANDLERS[t] = verificationVector;

const exercised: Record<string, number> = {};
const count = (v: Vec): void => {
  exercised[v.type] = (exercised[v.type] ?? 0) + 1;
};

const b64OrEmpty = (s?: string): Uint8Array =>
  s ? b64d(s) : new Uint8Array(0);
const hwOf = (h: Json): HighWater => ({
  gen: h.gen,
  serial: h.serial,
  minValid: h.min_valid,
});

function memOf(m: Json): AccountMemory {
  expect([0, 1]).toContain(m.everEnrolled);
  return {
    pin: b64OrEmpty(m.pin),
    everEnrolled: m.everEnrolled === 1,
    acceptedPin: b64OrEmpty(m.acceptedPin),
  };
}

async function trustOf(v: Vec): Promise<Trust | null> {
  const t = await newTrust(b64d(v.anchors));
  for (const s of v.trust ?? []) await t?.addSigned(b64d(s));
  return t;
}

async function prevHeadOf(v: Vec) {
  const h = await parseChainHead(b64d(v.prev_head));
  expect(h).not.toBeNull();
  return h as NonNullable<typeof h>;
}

function expectReason(v: Vec, reason: string): void {
  expect(reason).toBe(v.expect.reason);
  expect(verdictOf(reason)).toBe(v.expect.verdict);
}

let hwMoved = 0;

function expectHead(v: Vec, head: Parameters<typeof chainHeadBytes>[0]): void {
  expect(headFits(head)).toBe(chainHeadBytes(head) !== null);
  if (!v.expect.head_b64) return;
  const b = chainHeadBytes(head);
  expect(b && b64e(b)).toBe(v.expect.head_b64);
}

const P384_D_PKCS8 =
  '304e020100301006072a8648ce3d020106052b81040022043730350201010430';

async function dkxPair(
  d: Uint8Array,
): Promise<{ privateKey: unknown; publicKey: unknown }> {
  const { subtle } = gCrypto.crypto!;
  const alg = { name: 'ECDH', namedCurve: 'P-384' };
  const der = new Uint8Array([...fromHex(P384_D_PKCS8), ...d]);
  const privateKey = await subtle.importKey('pkcs8', der, alg, true, [
    'deriveBits',
  ]);
  const { x, y } = await subtle.exportKey('jwk', privateKey);
  const publicKey = await subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-384', x, y },
    alg,
    true,
    [],
  );
  return { privateKey, publicKey };
}

const VERDICT_CHECKS: Record<string, (v: Vec) => Promise<void>> = {
  chain: async v => {
    const t = await trustOf(v);
    if (!t) return expectReason(v, 'malformed');
    expect(['new-secret', 'history']).toContain(v.use);
    const hw = hwOf(v.hw);
    const from = await prevHeadOf(v);
    const out = await verifyChain(
      t,
      hw,
      from,
      {
        bundles: (v.bundles as string[]).map(b64d),
        status: b64d(v.bytes_b64!),
      },
      memOf(v.mem),
      v.now_ms,
      v.use as Use,
    );
    expectReason(v, out.reason);
    expect(out.status.reason).toBe(out.reason);
    expectHead(v, out.head);
    expect(b64e(chainHeadBytes(from)!)).toBe(v.prev_head);
    if (out.status.status) {
      expect(out.hw).toEqual(maxHW(hw, t.highWater()));
      expect([out.hw.gen, out.hw.serial]).toEqual([
        out.status.status.delegation_gen,
        out.status.status.delegation_serial,
      ]);
      if (
        out.hw.gen !== hw.gen ||
        out.hw.serial !== hw.serial ||
        out.hw.minValid !== hw.minValid
      ) {
        hwMoved++;
      }
    } else {
      expect(out.hw).toBe(hw);
    }
  },
  'bundle-verify': async v => {
    const t = await trustOf(v);
    expect(t).not.toBeNull();
    const fix = v.fix ? b64d(v.fix) : undefined;
    const prev = await prevHeadOf(v);
    const out = await verifyBundle(
      t as Trust,
      hwOf(v.hw),
      prev,
      b64d(v.bytes_b64!),
      fix,
    );
    expectReason(v, out.reason);
    expectHead(v, out.head);
    expect(b64e(chainHeadBytes(prev)!)).toBe(v.prev_head);
    if (out.reason !== 'ok') expect(out.head).toBe(prev);
  },
  'for-op': async v => {
    const b = b64d(v.bytes_b64!);
    let refusal: string;
    let contexts: string[];
    if (v.input!.tag === 'intent') {
      const x = await decodeAs('intent', b);
      expect(x).not.toBeNull();
      refusal = intentForOp(x!, v.input!.actor, v.input!.pop, v.input!.root_cancels);
      contexts = ['transition_invalid'];
    } else {
      expect(v.input!.tag).toBe('recovery-bind');
      const x = await decodeAs('recovery-bind', b);
      expect(x).not.toBeNull();
      refusal = recoveryBindForKind(x!);
      contexts = ['device_rule', 'malformed'];
    }
    expect(refusal).toBe(v.expect.refusal);
    if (refusal === '') expect(v.expect.reason).toBe('ok');
    else expect(contexts).toContain(v.expect.reason);
    expect(verdictOf(v.expect.reason)).toBe(v.expect.verdict);
  },
  'device-ledger': async v => {
    const t = await trustOf(v);
    expect(t).not.toBeNull();
    const from = await parseDeviceHead(
      b64d(v.prev_device_head),
      b64d(v.prev_head),
    );
    expect(from).not.toBeNull();
    expect(['new-secret', 'history']).toContain(v.use);
    const out = await verifyDeviceLedger(
      t as Trust,
      hwOf(v.hw),
      from!,
      {
        chainBundles: (v.bundles as string[]).map(b64d),
        deviceBundles: (v.device_bundles as string[]).map(b64d),
        status: b64d(v.bytes_b64!),
        deviceStatus: b64d(v.device_status),
      },
      memOf(v.mem),
      v.now_ms,
      v.use as Use,
    );
    expectReason(v, out.reason);
    if (!STATE_REASONS.has(out.reason)) {
      expect(out.device).toBe(from);
      expect(out.chain).toBe(from!.chain);
    }
    if (!v.expect.device_head_b64) return;
    const bytes = await deviceHeadBytes(out.device);
    expect(b64e(chainHeadBytes(out.chain)!)).toBe(v.expect.head_b64);
    expect(bytes && b64e(bytes[1])).toBe(v.expect.head_b64);
    expect(bytes && b64e(bytes[0])).toBe(v.expect.device_head_b64);
  },
  'device-wrap-open': async v => {
    const h = await parseDeviceHead(
      b64d(v.prev_device_head),
      b64d(v.prev_head),
    );
    expect(h).not.toBeNull();
    const dkx = await dkxPair(b64d(v.recipient_dkx_d));
    const out = await verifyDeviceWrap(h!, b64d(v.bytes_b64!), dkx);
    expectReason(v, out.reason);
    if (out.reason !== 'ok') {
      expect(out.secrets).toBeNull();
      expect(out.use).toBeNull();
      return;
    }
    expect(out.use).toBe(v.expect.wrap_use);
    expect(out.secrets!.ek_pkcs8.length).toBeGreaterThan(0);
  },
  'apply-device-op': async v => {
    const i = v.input!;
    const h = i.head;
    const [set, refusal] = await applyDeviceOp(
      b64d(v.bytes_b64!),
      {
        op: i.op,
        actor: i.actor,
        new: i.new_dev ? await prim.parseDev(i.new_dev) : null,
        removed: i.removed,
        bind: b64OrEmpty(i.bind_b64),
        bindWait: i.bind_wait,
        priorSig: i.prior_sig,
        rootForm: i.root_form,
        head: {
          state: h.state,
          seq: h.seq,
          entryDigest: b64OrEmpty(h.entry_digest_b64),
          rootDigest: b64OrEmpty(h.root_digest_b64),
          forceUnverified: h.force_unverified,
        },
        outcome: i.outcome,
        proposingAnbMs: i.proposing_anb_ms,
      },
      i.issued_at_ms,
      i.delta_ms,
    );
    expect(refusal).toBe(v.expect.refusal);
    expect(v.expect.reason).toBe(refusal === '' ? 'ok' : 'device_rule');
    expect(verdictOf(v.expect.reason)).toBe(v.expect.verdict);
    if (refusal !== '') {
      expect(set).toBeNull();
      return;
    }
    expect(b64e(set!)).toBe(v.expect.set_b64);
  },
  normalize: async v => {
    expect(v.expect.reason).toBe('ok');
    const i = v.input!;
    const got = await normalizeDeviceSet(b64d(v.bytes_b64!), {
      activate: i.activate,
      burnRecovery: i.burn_recovery,
      completeSlot: i.complete_slot,
      clearPending: i.clear_pending,
      emptySlot: i.empty_slot,
    });
    expect(got && b64e(got)).toBe(v.expect.set_b64);
  },
  pattern: async v => {
    expect(v.input!.tag).toBe('relay-recover');
    expectReason(v, await checkRelayRecover(b64d(v.bytes_b64!)));
  },
  p1: async v => {
    expect(v.input!.mode).toBe('status');
    const msgOf = async (s: string): Promise<Uint8Array> => {
      const sg = await decodeAs('signed', b64d(s));
      expect(sg?.type).toBe('status');
      return sg!.msg;
    };
    const after = await msgOf(v.bytes_b64!);
    const before = await msgOf(v.input!.other_b64);
    expect(equalBytes(before, after)).toBe(true);
    expect(b64e(after)).toBe(v.expect.reencoded_b64);
    expectReason(v, 'ok');
  },
};

for (const [t, check] of Object.entries(VERDICT_CHECKS)) {
  PRIM[t] = async v => {
    if (Object.hasOwn(A2_HANDLERS, t)) await A2_HANDLERS[t](v);
    await check(v);
    count(v);
  };
}

async function layout(v: Vec): Promise<void> {
  expect(Object.hasOwn(LAYOUTS, v.type)).toBe(true);
  const bytes = b64d(v.bytes_b64!);
  if (!ok(v)) {
    expect(await settles(decode(v.type, bytes))).toBe(false);
    return;
  }
  const values = await decode(v.type, bytes);
  expect(b64e(encode(v.type, values))).toBe(v.expect.reencoded_b64);
}

beforeAll(() => {
  setAuthorityCryptoBackend(webCryptoAuthorityBackend);
});

afterAll(() => {
  setAuthorityCryptoBackend(null);
});

describe('authority vectors (Mobile TS port)', () => {
  it('are the pinned, unedited upstream copy', async () => {
    const newline = text.indexOf('\n');
    expect(HEADER_LINE.test(text.slice(0, newline))).toBe(true);
    const body = Buffer.from(text.slice(newline + 1), 'utf8');
    const digest = toHex(await prim.sha384(new Uint8Array(body)));
    expect(digest).toBe(file.vectors_sha384);
    expect(digest).toBe(VECTORS_SHA384);
  });

  it('cover every layout the port declares', () => {
    const declared = new Set(
      vectors
        .filter(v => v.type === 'layout-fields')
        .map(v => v.input!.layout),
    );
    expect([...declared].sort()).toEqual(Object.keys(LAYOUTS).sort());
  });
});

describe('all 573 authority vectors verify under Mobile TS port', () => {
  for (const v of vectors) {
    it(
      v.name,
      async () => {
        expect.hasAssertions();
        await (Object.hasOwn(PRIM, v.type) ? PRIM[v.type] : layout)(v);
        expect(v.name.length).toBeGreaterThan(0);
      },
      30_000,
    );
  }
});

describe('verdict parity coverage', () => {
  it('exercised every verdict-checked vector type, every vector of it', () => {
    for (const t of Object.keys(VERDICT_CHECKS)) {
      const n = vectors.filter(v => v.type === t).length;
      expect(n).toBeGreaterThan(0);
      expect(exercised[t] ?? 0).toBe(n);
    }
  });

  it('saw a verified status move the HW, so the T5 checks bite', () => {
    expect(hwMoved).toBeGreaterThan(0);
  });

  it('keeps the Reason table of the contract', () => {
    expect(Object.keys(REASONS).sort()).toEqual(Object.keys(VERDICT).sort());
    for (const [r, verdict] of Object.entries(VERDICT)) {
      expect(verdictOf(r)).toBe(verdict);
    }
    expect(verdictOf('no-such-reason')).toBe('withhold');
  });
});
