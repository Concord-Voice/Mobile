import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import {
  validateVerdict,
  inspectBytecode,
  extractVerdict,
  prefix,
  runCommand,
  nativeSelection,
  resolvedAndroidEngine,
  startLogCollector,
  sdkAdb,
  androidObserveFailure,
  iosObserveFailure,
  awaitVerdict,
  observe,
  ProbeFailure,
} from './run.mjs';

const expected = {
  schema: 1,
  nonce: 'a'.repeat(32),
  sourceHead: 'b'.repeat(40),
  platform: 'ios',
  rnVersion: '0.89.1',
  reactVersion: '19.3.1',
  ossVersion: '1.0.0',
  hbcVersion: 99,
};
const iosCases = [
  'layout',
  'nativeVersion',
  'hermesRuntime',
  'nativeAvailable',
  'identityRoundTrip',
  'channelRoundTrip',
  'tamperRefusal',
  'wrongPasswordRefusal',
  'wrongKindRefusal',
  'releasedHandleRefusal',
  'splitCredential',
  'accountMemory',
  'cleanup',
];
function verdict(platform = 'ios') {
  // Both platforms now run the full native case list.
  const names = iosCases;
  return {
    schema: 1,
    nonce: expected.nonce,
    sourceHead: expected.sourceHead,
    platform,
    rnVersion: '0.89.1',
    reactVersion: '19.3.1',
    hermes: { ossVersion: '1.0.0', build: 'Release' },
    checks: Object.fromEntries(names.map(name => [name, true])),
    passed: true,
    failureCase: null,
  };
}
test('accepts complete iOS and Android bridge execution', () => {
  assert.deepEqual(validateVerdict(verdict(), expected), verdict());
  const android = verdict('android');
  assert.deepEqual(
    validateVerdict(android, { ...expected, platform: 'android' }),
    android,
  );
});
test('rejects stale nonce and wrong native or engine versions', () => {
  for (const change of [
    { nonce: 'c'.repeat(32) },
    { rnVersion: '0.87.1' },
    { hermes: { ossVersion: '0.99.0', build: 'Release' } },
    { hermes: { ossVersion: '1.0.0', build: 'Debug' } },
  ]) {
    assert.throws(() => validateVerdict({ ...verdict(), ...change }, expected));
  }
});
test('rejects missing, failed or extra cases and false success', () => {
  const absent = verdict();
  delete absent.checks.tamperRefusal;
  const extra = verdict();
  extra.checks.inventedCrypto = true;
  const failed = verdict();
  failed.checks.tamperRefusal = false;
  for (const value of [
    absent,
    extra,
    failed,
    { ...verdict(), passed: false },
  ]) {
    assert.throws(() => validateVerdict(value, expected));
  }
});
test('rejects unknown or secret-bearing fields without echoing their values', () => {
  const marker = 'synthetic-value-must-not-be-logged';
  for (const value of [
    { ...verdict(), plaintext: marker },
    { ...verdict(), hermes: { ...verdict().hermes, secret: marker } },
  ]) {
    assert.throws(
      () => validateVerdict(value, expected),
      error => !error.message.includes(marker),
    );
  }
});
test('requires actual Hermes bytecode magic and matching version', () => {
  const bytes = Buffer.alloc(12);
  bytes.writeBigUInt64LE(0x1f1903c103bc1fc6n);
  bytes.writeUInt32LE(99, 8);
  assert.equal(inspectBytecode(bytes, 99), 99);
  assert.throws(() => inspectBytecode(Buffer.from('plain JavaScript'), 99));
  assert.throws(() => inspectBytecode(bytes, 98));
  assert.throws(() => inspectBytecode(bytes.subarray(0, 8), 99));
});
test('ignores another PID and rejects duplicate or malformed native reports', () => {
  const message = prefix + JSON.stringify(verdict());
  const row = processID => JSON.stringify({ processID, eventMessage: message });
  assert.equal(extractVerdict(row(99), expected, 42), null);
  assert.deepEqual(extractVerdict(row(42), expected, 42), verdict());
  assert.throws(() => extractVerdict(row(42) + '\n' + row(42), expected, 42));
  assert.throws(() =>
    extractVerdict(
      JSON.stringify({ processID: 42, eventMessage: prefix + '{bad' }),
      expected,
      42,
    ),
  );
});
test('a failed verdict from an earlier launch fails the run after a relaunch', () => {
  const row = (processID, value) =>
    JSON.stringify({ processID, eventMessage: prefix + JSON.stringify(value) });
  const failed = { ...verdict(), passed: false };
  assert.throws(
    () => extractVerdict(row(41, failed) + '\n' + row(42, verdict()), expected, 42),
    { message: 'runtime-cases-failed' },
  );
  const otherRun = { ...failed, nonce: 'another-run' };
  assert.equal(extractVerdict(row(41, otherRun), expected, 42), null);
  assert.deepEqual(
    extractVerdict(row(41, verdict()) + '\n' + row(42, verdict()), expected, 42),
    verdict(),
  );
});
test('bounds real subprocesses and never propagates raw stderr', async () => {
  assert.equal(
    await runCommand(process.execPath, ['-e', 'process.stdout.write("ok")']),
    'ok',
  );
  assert.equal(
    await runCommand(
      process.execPath,
      ['-e', 'process.stdin.pipe(process.stdout)'],
      { input: 'no\n' },
    ),
    'no\n',
  );
  await assert.rejects(
    runCommand(process.execPath, [
      '-e',
      'process.stderr.write("must-not-escape");process.exit(2)',
    ]),
    error => error.message === 'platform-command-failed',
  );
  await assert.rejects(
    runCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      timeout: 50,
    }),
    error => error.message === 'platform-command-failed',
  );
});

test('permits a failure-only private sanitizer without propagating raw subprocess output', async () => {
  let captured;
  await assert.rejects(
    runCommand(
      process.execPath,
      [
        '-e',
        'process.stdout.write("compiler diagnostic");process.stderr.write("synthetic-private-value");process.exit(2);',
      ],
      {
        onFailure: value => {
          captured = value;
        },
      },
    ),
    error => error.message === 'platform-command-failed',
  );
  assert.equal(captured.stdout, 'compiler diagnostic');
  assert.equal(captured.stderr, 'synthetic-private-value');
  assert.equal(captured.timedOut, false);
  assert.equal(captured.exitCode, 2);
});

test('reports a timeout kill to the failure sanitizer', async () => {
  let captured;
  await assert.rejects(
    runCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      timeout: 50,
      onFailure: value => {
        captured = value;
      },
    }),
    error => error.message === 'platform-command-failed',
  );
  assert.equal(captured.timedOut, true);
  assert.equal(captured.signal, 'SIGTERM');
});

test('sanitizes a failed simctl step to fixed fields and plain words', () => {
  assert.deepEqual(
    iosObserveFailure('launch', {
      stdout: '',
      stderr: '',
      timedOut: true,
      signal: 'SIGTERM',
      exitCode: null,
    }),
    {
      iosObserveFailure: {
        step: 'launch',
        timedOut: true,
        signal: 'SIGTERM',
        emptyOutput: true,
      },
    },
  );
  const failed = iosObserveFailure('install', {
    stdout: '',
    stderr:
      'An error was encountered processing the command /Users/x/a.app token=abc123',
    timedOut: false,
    signal: 'bogus value',
    exitCode: 149,
  }).iosObserveFailure;
  assert.equal(failed.exitCode, 149);
  assert.equal(failed.signal, undefined);
  assert.deepEqual(failed.words, [
    'An',
    'error',
    'was',
    'encountered',
    'processing',
    'the',
    'command',
  ]);
});

test('binds native dependency selections independently of the compiler package', () => {
  const lock =
    'PODS:\n  - hermes-engine (260318099.0.9):\n    - hermes-engine/Pre-built (= 260318099.0.9)\n';
  const properties = 'HERMES_VERSION_NAME=260318099.0.9\n';
  assert.equal(nativeSelection('ios', lock), '260318099.0.9');
  assert.equal(nativeSelection('android', properties), '260318099.0.9');
  assert.throws(() =>
    nativeSelection('ios', lock.replace('260318099.0.9', '250829098.0.17')),
  );
  assert.throws(() => nativeSelection('ios', 'PODS:\n'));
  assert.throws(() =>
    nativeSelection('android', 'HERMES_VERSION_NAME=unknown'),
  );
  const dependency =
    'com.facebook.hermes:hermes-android:260318099.0.9\n   Variant releaseRuntimeElements-published:\n';
  assert.equal(
    resolvedAndroidEngine(dependency, '260318099.0.9'),
    'com.facebook.hermes:hermes-android:260318099.0.9',
  );
  assert.throws(() => resolvedAndroidEngine(dependency, '250829098.0.17'));
  assert.throws(() =>
    resolvedAndroidEngine(
      dependency.replace('com.facebook.hermes', 'com.example'),
      '260318099.0.9',
    ),
  );
});

test('collects a real bounded live child stream and preserves PID and nonce filtering', async () => {
  const row = JSON.stringify({
    processID: 42,
    eventMessage: prefix + JSON.stringify(verdict()),
  });
  const code = `process.stdout.write(${JSON.stringify(
    row + '\n',
  )});setInterval(()=>{},1000);`;
  const collector = await startLogCollector(process.execPath, ['-e', code]);
  try {
    const deadline = Date.now() + 3000;
    while (!collector.read().includes(prefix) && Date.now() < deadline) {
      await new Promise(done => setTimeout(done, 10));
    }
    assert.deepEqual(extractVerdict(collector.read(), expected, 42), verdict());
    assert.equal(extractVerdict(collector.read(), expected, 99), null);
    assert.equal(
      extractVerdict(
        collector.read(),
        { ...expected, nonce: 'c'.repeat(32) },
        42,
      ),
      null,
    );
  } finally {
    await collector.stop();
  }
});

test('fails closed on collector exit and oversized output without leaking child stderr', async () => {
  for (const [code, failure] of [
    [
      'process.stderr.write("synthetic-must-not-escape");process.exit(2);',
      'native-log-collector-exited',
    ],
    [
      'process.stdout.write(Buffer.alloc(4*1024*1024+65536,120));setInterval(()=>{},1000);',
      'native-log-limit',
    ],
  ]) {
    const collector = await startLogCollector(process.execPath, ['-e', code]);
    const deadline = Date.now() + 3000;
    let caught;
    while (Date.now() < deadline) {
      try {
        collector.read();
      } catch (error) {
        caught = error;
        break;
      }
      await new Promise(done => setTimeout(done, 10));
    }
    assert.equal(caught?.message, failure);
    await assert.rejects(collector.stop(), error => error.message === failure);
  }
});

test('resolves adb from the SDK and refuses without ANDROID_HOME', () => {
  assert.equal(sdkAdb({ ANDROID_HOME: '/sdk' }), '/sdk/platform-tools/adb');
  assert.throws(() => sdkAdb({}), /android-sdk-unavailable/);
});

test('reports only a sanitized category for a failed adb step', () => {
  assert.deepEqual(
    androidObserveFailure(
      'install',
      'Performing Install\nFailure [INSTALL_FAILED_INSUFFICIENT_STORAGE: /data/secret]',
    ),
    {
      androidObserveFailure: {
        step: 'install',
        category: 'INSTALL_FAILED_INSUFFICIENT_STORAGE',
        emptyOutput: false,
      },
    },
  );
  assert.equal(
    androidObserveFailure('launch', 'adb: device offline').androidObserveFailure
      .category,
    'device-unavailable',
  );
  assert.equal(
    androidObserveFailure(
      'launch',
      'Error: Activity class {com.x/com.x.Main} does not exist.',
    ).androidObserveFailure.category,
    'activity-missing',
  );
  assert.equal(
    androidObserveFailure(
      'install',
      'adb: failed to install x.apk: Failure [DELETE_FAILED_INTERNAL_ERROR]',
    ).androidObserveFailure.category,
    'DELETE_FAILED_INTERNAL_ERROR',
  );
  assert.equal(
    androidObserveFailure(
      'install',
      'cmd: Failure calling service package: Broken pipe (32)',
    ).androidObserveFailure.category,
    'adb-transport',
  );
  assert.equal(
    androidObserveFailure('install', '\n').androidObserveFailure.emptyOutput,
    true,
  );
  assert.deepEqual(
    androidObserveFailure(
      'install',
      'Performing Streamed Install\nadb: failed to copy /tmp/run-7f3a/app.apk: Read-only file system abc123DEF',
    ).androidObserveFailure.words,
    ['adb', 'failed', 'to', 'copy', 'file', 'system'],
  );
  assert.deepEqual(
    androidObserveFailure(
      'install',
      "Exception occurred while executing 'install':\njava.lang.IllegalStateException: secret-123\n\tat com.android.server.pm.Foo.bar(Foo.java:12)",
    ).androidObserveFailure,
    {
      step: 'install',
      category: 'package-service-exception',
      exception: 'java.lang.IllegalStateException',
      emptyOutput: false,
    },
  );
  const other = androidObserveFailure('launch', 'token=abc123 secret path');
  assert.equal(other.androidObserveFailure.category, 'command-failed');
  assert.ok(!JSON.stringify(other).includes('abc123'));
});

test(
  'awaitVerdict relaunches once after a stuck launch or a missed verdict, then fails',
  { timeout: 5000 },
  async () => {
    const opts = {
      window: 20,
      relaunches: 1,
      wait: () => new Promise(r => setTimeout(r, 2)),
    };
    const stuck = attempt => {
      if (attempt === 0) throw new ProbeFailure('platform-command-failed');
    };
    assert.equal(await awaitVerdict(stuck, async () => 'ok', opts), 'ok');

    // The first launch's verdict never reaches the log stream; the relaunch's does.
    let launched;
    const verdict = await awaitVerdict(
      async attempt => {
        launched = attempt;
      },
      async () => (launched === 1 ? 'ok' : null),
      opts,
    );
    assert.equal(verdict, 'ok');

    // Exactly one relaunch, never more; none when relaunches is 0.
    for (const [relaunches, expected] of [
      [1, [0, 1]],
      [0, [0]],
    ]) {
      const attempts = [];
      await assert.rejects(
        awaitVerdict(
          async attempt => {
            attempts.push(attempt);
          },
          async () => null,
          { ...opts, relaunches },
        ),
        { message: 'runtime-verdict-timeout' },
      );
      assert.deepEqual(attempts, expected);
    }
    // Two stuck launches fail with the launch failure, not a timeout.
    const stuckTwice = [];
    await assert.rejects(
      awaitVerdict(
        async attempt => {
          stuckTwice.push(attempt);
          throw new ProbeFailure('platform-command-failed');
        },
        async () => 'ok',
        opts,
      ),
      { message: 'platform-command-failed' },
    );
    assert.deepEqual(stuckTwice, [0, 1]);
    // Only the two listed codes are retried, whether launch or check raises the failure.
    for (const failure of [
      new ProbeFailure('application-not-running'),
      new Error('unexpected'),
    ]) {
      let launches = 0;
      await assert.rejects(
        awaitVerdict(
          async () => {
            launches++;
            throw failure;
          },
          async () => 'ok',
          opts,
        ),
        failure,
      );
      assert.equal(launches, 1);
    }
    let calls = 0;
    await assert.rejects(
      awaitVerdict(
        async () => {
          calls++;
        },
        async () => {
          throw new ProbeFailure('application-exited');
        },
        opts,
      ),
      { message: 'application-exited' },
    );
    assert.equal(calls, 1);
  },
);

for (const hung of [1, 2])
  test(
    `iOS observe survives ${hung} simctl launch(es) in a row that hang until the timeout`,
    { timeout: 30000 },
    async () => {
      const owned = await mkdtemp(join(tmpdir(), 'native-ios-observe-'));
      const path = process.env.PATH;
      try {
        const app = join(owned, 'ConcordVoice.app');
        const framework = join(app, 'Frameworks/hermesvm.framework');
        const bin = join(owned, 'bin');
        const calls = join(owned, 'calls');
        const manifest = join(owned, 'manifest.json');
        const output = join(owned, 'runtime.json');
        await mkdir(framework, { recursive: true });
        await mkdir(bin);
        const bytes = Buffer.alloc(12);
        bytes.writeBigUInt64LE(0x1f1903c103bc1fc6n);
        bytes.writeUInt32LE(expected.hbcVersion, 8);
        await writeFile(join(app, 'main.jsbundle'), bytes);
        await writeFile(join(framework, 'hermesvm'), 'synthetic');
        await writeFile(manifest, JSON.stringify(expected));
        // The launched "app" is this test process, so its pid is alive. The first
        // `hung` launches hang; the log stream carries the verdict only after the next.
        const row = JSON.stringify({
          processID: process.pid,
          eventMessage: prefix + JSON.stringify(verdict()),
        });
        await writeFile(
          join(bin, 'xcrun'),
          `#!/usr/bin/env node
const fs=require('node:fs');
const calls=${JSON.stringify(calls)};
const command=process.argv[3];
const launches=()=>fs.readFileSync(calls,'utf8').split('\\n').filter(c=>c==='launch').length;
fs.appendFileSync(calls,command+'\\n');
if(command==='launch'){
  if(launches()<=${hung})setInterval(()=>{},1000);
  else console.log('com.concordvoice.mobile: ${process.pid}');
}else if(command==='spawn'){
  const poll=setInterval(()=>{
    if(launches()<=${hung})return;
    clearInterval(poll);
    console.log(${JSON.stringify(row)});
    setInterval(()=>{},1000);
  },20);
}
`,
          { mode: 0o700 },
        );
        process.env.PATH = `${bin}${delimiter}${path}`;
        await observe(
          'ios',
          '11111111-1111-4111-8111-111111111111',
          app,
          manifest,
          output,
          {},
          { launchTimeout: 2000 },
        );
        assert.equal(JSON.parse(await readFile(output, 'utf8')).passed, true);
        assert.deepEqual((await readFile(calls, 'utf8')).trim().split('\n'), [
          'install',
          'spawn',
          'launch',
          ...Array(hung).fill(['terminate', 'launch']).flat(),
        ]);
      } finally {
        process.env.PATH = path;
        await rm(owned, { recursive: true, force: true });
      }
    },
  );
