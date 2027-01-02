import { buildRecoveryPortalUrl } from '../utils/recoveryPortalUrl';

describe('buildRecoveryPortalUrl', () => {
  it('normalizes valid https URLs with and without ports or paths', () => {
    expect(buildRecoveryPortalUrl('https://api.example.test')).toBe(
      'https://api.example.test/recovery/',
    );
    expect(buildRecoveryPortalUrl('  https://api.example.test/api/v1  ')).toBe(
      'https://api.example.test/recovery/',
    );
    expect(buildRecoveryPortalUrl('https://api.example.test:8443/v1')).toBe(
      'https://api.example.test:8443/recovery/',
    );
  });

  it('allows loopback http only when allowLoopbackHttp is true', () => {
    expect(
      buildRecoveryPortalUrl('http://127.0.0.1:8080/api', {
        allowLoopbackHttp: true,
      }),
    ).toBe('http://127.0.0.1:8080/recovery/');
    expect(
      buildRecoveryPortalUrl('http://localhost:3000', {
        allowLoopbackHttp: true,
      }),
    ).toBe('http://localhost:3000/recovery/');
    expect(
      buildRecoveryPortalUrl('http://[::1]:8080/v1', {
        allowLoopbackHttp: true,
      }),
    ).toBe('http://[::1]:8080/recovery/');

    expect(
      buildRecoveryPortalUrl('http://127.0.0.1:8080/api', {
        allowLoopbackHttp: false,
      }),
    ).toBeNull();
    expect(
      buildRecoveryPortalUrl('http://localhost:3000', {
        allowLoopbackHttp: false,
      }),
    ).toBeNull();
    expect(
      buildRecoveryPortalUrl('http://[::1]:8080', {
        allowLoopbackHttp: false,
      }),
    ).toBeNull();
  });

  it('rejects non-loopback http even when allowLoopbackHttp is true', () => {
    expect(
      buildRecoveryPortalUrl('http://api.example.test', {
        allowLoopbackHttp: true,
      }),
    ).toBeNull();
    expect(
      buildRecoveryPortalUrl('http://192.168.1.10:8080', {
        allowLoopbackHttp: true,
      }),
    ).toBeNull();
  });

  it('rejects userinfo, query, fragment, backslash, control chars, non-http schemes, and invalid inputs', () => {
    expect(buildRecoveryPortalUrl('https://user:pass@api.example.test')).toBeNull();
    expect(buildRecoveryPortalUrl('https://api.example.test?foo=bar')).toBeNull();
    expect(buildRecoveryPortalUrl('https://api.example.test#frag')).toBeNull();
    expect(buildRecoveryPortalUrl('https://api.example.test\\evil')).toBeNull();
    expect(buildRecoveryPortalUrl('https://api.example.test\n/bad')).toBeNull();
    expect(buildRecoveryPortalUrl('https://api.example.test\u0000')).toBeNull();
    const scriptScheme = ['java', 'script:alert(1)'].join('');
    expect(buildRecoveryPortalUrl(scriptScheme)).toBeNull();
    expect(buildRecoveryPortalUrl('file:///etc/passwd')).toBeNull();
    expect(buildRecoveryPortalUrl('concord://recovery')).toBeNull();
    expect(buildRecoveryPortalUrl('')).toBeNull();
    expect(buildRecoveryPortalUrl('   ')).toBeNull();
    expect(buildRecoveryPortalUrl(null as unknown as string)).toBeNull();
    expect(buildRecoveryPortalUrl(undefined as unknown as string)).toBeNull();
    expect(buildRecoveryPortalUrl('not-a-url')).toBeNull();
  });
});
