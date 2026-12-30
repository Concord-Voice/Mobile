import {
  isRegistrationPasswordValid,
  registrationPolicies,
  serviceInviteRequired,
} from '../core/registration';

describe('registration password validation', () => {
  it.each([
    ['rejects an eight byte password', 'Ab1!abcd', false],
    ['rejects an eleven byte password', 'Ab1!abcdefg', false],
    ['accepts the minimum twelve byte password', 'Ab1!abcdefgh', true],
    ['accepts the maximum 128 byte password', `A1!${'a'.repeat(125)}`, true],
    ['rejects 129 bytes', `A1!${'a'.repeat(126)}`, false],
    ['rejects only two ASCII categories', 'Abcdefghijkl', false],
    ['accepts three ASCII categories', 'Abcdefghij12', true],
    ['counts multi-byte code points by UTF-8 bytes', `A1!${'🙂'.repeat(31)}`, true],
    ['rejects a lone surrogate', `A1!${'a'.repeat(9)}\ud800`, false],
  ])('%s', (_name, password, expected) => {
    expect(isRegistrationPasswordValid(password)).toBe(expected);
  });
});

describe('registration policy links', () => {
  it('uses the selected server’s HTTPS policy URLs', () => {
    expect(
      registrationPolicies({
        auth: {
          termsUrl: 'https://server.example.test/terms',
          privacyPolicyUrl: 'https://server.example.test/privacy',
        },
      }),
    ).toEqual({
      terms: 'https://server.example.test/terms',
      privacy: 'https://server.example.test/privacy',
      mfaRequired: false,
    });
  });

  it('uses a per-document Concord Voice fallback for missing or malformed URLs', () => {
    expect(registrationPolicies(undefined)).toEqual({
      terms: 'https://concordvoice.com/terms',
      privacy: 'https://concordvoice.com/privacy-policy',
      mfaRequired: false,
    });
    expect(
      registrationPolicies({
        auth: {
          termsUrl: 'https://server.example.test/terms',
          privacyPolicyUrl: 'java' + 'script:alert(1)',
        },
      }),
    ).toEqual({
      terms: 'https://server.example.test/terms',
      privacy: 'https://concordvoice.com/privacy-policy',
      mfaRequired: false,
    });
  });

  it.each([
    ['true', { mfaRequiredAtSignup: true }, true],
    ['the string "true"', { mfaRequiredAtSignup: 'true' }, false],
    ['missing', {}, false],
  ])(
    'reports whether signup requires MFA when the flag is %s',
    (_name, auth, mfaRequired) => {
      expect(registrationPolicies({ auth })).toMatchObject({ mfaRequired });
    },
  );
});

describe('serviceInviteRequired', () => {
  it.each([
    [{ auth: { serviceInviteRequired: true } }, true],
    [{ auth: { serviceInviteRequired: false } }, false],
    [{ auth: { serviceInviteRequired: 'true' } }, false],
    [{ auth: {} }, false],
    [null, false],
  ])('reads %j as %s', (payload, expected) => {
    expect(serviceInviteRequired(payload)).toBe(expected);
  });
});
