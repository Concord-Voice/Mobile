import {
  AccountInRecoveryErrorBodySchema,
  AccountRecoveryInProgressErrorBodySchema,
  BeginPrimaryEmailChangeResponseSchema,
  ConfirmPrimaryEmailChangeResponseSchema,
  extractApiErrorDetails,
  extractRefusalCode,
  ForgotPasswordSendCodeResponseSchema,
  isAccountInRecoveryBody,
  isAccountRecoveryInProgressBody,
  parseContinuationTokenPair,
  parsePostRecoveryCooldown,
  parseRetryAfterTimestampMs,
  parseSecondaryMfaRequired,
  PhoneMfaOfferSchema,
  SecondaryMFARequiredBodySchema,
  SendSecondaryMFAResponseSchema,
} from '../core/accountAuthContracts';

describe('accountAuthContracts', () => {
  describe('PhoneMfaOfferSchema', () => {
    it('accepts valid masked destination and unique routes', () => {
      expect(
        PhoneMfaOfferSchema.safeParse({
          masked_destination: '+******1234',
          routes: ['text'],
        }).success,
      ).toBe(true);
      expect(
        PhoneMfaOfferSchema.safeParse({
          masked_destination: '+***********9876',
          routes: ['text', 'whatsapp'],
        }).success,
      ).toBe(true);
    });

    it('rejects invalid masked destinations, empty routes, duplicates, and extra keys', () => {
      expect(
        PhoneMfaOfferSchema.safeParse({
          masked_destination: '+***1234',
          routes: ['text'],
        }).success,
      ).toBe(false);
      expect(
        PhoneMfaOfferSchema.safeParse({
          masked_destination: '+************1234',
          routes: ['text'],
        }).success,
      ).toBe(false);
      expect(
        PhoneMfaOfferSchema.safeParse({
          masked_destination: '+******1234',
          routes: [],
        }).success,
      ).toBe(false);
      expect(
        PhoneMfaOfferSchema.safeParse({
          masked_destination: '+******1234',
          routes: ['text', 'text'],
        }).success,
      ).toBe(false);
      expect(
        PhoneMfaOfferSchema.safeParse({
          masked_destination: '+******1234',
          routes: ['text'],
          extra: true,
        }).success,
      ).toBe(false);
    });
  });

  describe('SecondaryMFARequiredBodySchema & parseSecondaryMfaRequired', () => {
    const validPayload = {
      error: 'secondary MFA required',
      code: 'secondary_mfa_required',
      secondary_challenge_id: 'chal-123',
      secondary_methods: ['totp', 'webauthn', 'backup_email', 'phone'],
      webauthn_purpose: 'account.password_change_secondary',
      backup_emails: [{ id: 'be-1', masked_email: 'a***@example.test' }],
      phone_mfa: {
        masked_destination: '+******1234',
        routes: ['text', 'whatsapp'],
      },
    };

    it('accepts valid payloads with phone_mfa object, null, or omitted', () => {
      expect(parseSecondaryMfaRequired(validPayload)).toEqual(validPayload);
      expect(
        SecondaryMFARequiredBodySchema.safeParse({
          ...validPayload,
          phone_mfa: null,
        }).success,
      ).toBe(true);
      const withoutPhone = { ...validPayload };
      delete (withoutPhone as { phone_mfa?: unknown }).phone_mfa;
      expect(SecondaryMFARequiredBodySchema.safeParse(withoutPhone).success).toBe(
        true,
      );
    });

    it('rejects wrong code, unknown method, invalid phone_mfa regex, or duplicate routes', () => {
      expect(
        parseSecondaryMfaRequired({ ...validPayload, code: 'other_code' }),
      ).toBeNull();
      expect(
        SecondaryMFARequiredBodySchema.safeParse({
          ...validPayload,
          secondary_methods: ['sms'],
        }).success,
      ).toBe(false);
      expect(
        SecondaryMFARequiredBodySchema.safeParse({
          ...validPayload,
          phone_mfa: { masked_destination: '1234', routes: ['text'] },
        }).success,
      ).toBe(false);
      expect(
        SecondaryMFARequiredBodySchema.safeParse({
          ...validPayload,
          phone_mfa: {
            masked_destination: '+******1234',
            routes: ['whatsapp', 'whatsapp'],
          },
        }).success,
      ).toBe(false);
    });
  });

  describe('AccountInRecoveryErrorBodySchema & isAccountInRecoveryBody', () => {
    it('accepts code, error_code, or both and normalizes to account_in_recovery', () => {
      expect(
        AccountInRecoveryErrorBodySchema.parse({
          code: 'account_in_recovery',
          error: 'Account locked',
          portal_url: 'https://api.example.test/recovery/',
        }),
      ).toEqual({
        code: 'account_in_recovery',
        error: 'Account locked',
        portal_url: 'https://api.example.test/recovery/',
      });
      expect(
        AccountInRecoveryErrorBodySchema.parse({
          error_code: 'account_in_recovery',
        }),
      ).toEqual({
        code: 'account_in_recovery',
      });
      expect(
        isAccountInRecoveryBody({
          code: 'other',
          error_code: 'account_in_recovery',
        }),
      ).toBe(true);
      expect(
        isAccountInRecoveryBody({
          code: 'account_in_recovery',
          portal_url: null,
        }),
      ).toBe(true);
      expect(
        isAccountInRecoveryBody({
          error_code: 'account_in_recovery',
          error: 123,
        }),
      ).toBe(true);
    });

    it('rejects non-matching codes and non-object values', () => {
      expect(isAccountInRecoveryBody({ code: 'forbidden' })).toBe(false);
      expect(isAccountInRecoveryBody({ error_code: 'other' })).toBe(false);
      expect(isAccountInRecoveryBody({})).toBe(false);
      expect(isAccountInRecoveryBody(null)).toBe(false);
    });
  });

  describe('parsePostRecoveryCooldown', () => {
    it('accepts cooldown_until and cooldown_ends_at', () => {
      expect(
        parsePostRecoveryCooldown({
          code: 'post_recovery_cooldown',
          cooldown_until: '2027-01-03T00:00:00Z',
        }),
      ).toBe('2027-01-03T00:00:00Z');
      expect(
        parsePostRecoveryCooldown({
          code: 'post_recovery_cooldown',
          cooldown_ends_at: '2027-01-04T00:00:00Z',
        }),
      ).toBe('2027-01-04T00:00:00Z');
    });

    it('prefers cooldown_until when both are present', () => {
      expect(
        parsePostRecoveryCooldown({
          code: 'post_recovery_cooldown',
          cooldown_until: '2027-01-03T00:00:00Z',
          cooldown_ends_at: '2027-01-04T00:00:00Z',
        }),
      ).toBe('2027-01-03T00:00:00Z');
    });

    it('rejects non-matching codes or missing/empty timestamps', () => {
      expect(
        parsePostRecoveryCooldown({
          code: 'other_code',
          cooldown_until: '2027-01-03T00:00:00Z',
        }),
      ).toBeNull();
      expect(
        parsePostRecoveryCooldown({
          code: 'post_recovery_cooldown',
        }),
      ).toBeNull();
      expect(
        parsePostRecoveryCooldown({
          code: 'post_recovery_cooldown',
          cooldown_until: '',
          cooldown_ends_at: '',
        }),
      ).toBeNull();
    });
  });

  describe('isAccountRecoveryInProgressBody', () => {
    it('accepts code or error_code matching account_recovery_in_progress', () => {
      expect(
        isAccountRecoveryInProgressBody({
          code: 'account_recovery_in_progress',
        }),
      ).toBe(true);
      expect(
        isAccountRecoveryInProgressBody({
          error_code: 'account_recovery_in_progress',
        }),
      ).toBe(true);
      expect(
        AccountRecoveryInProgressErrorBodySchema.safeParse({
          code: 'account_in_recovery',
        }).success,
      ).toBe(false);
    });
  });

  describe('extractRefusalCode', () => {
    it('prefers code over error_code and handles non-objects', () => {
      expect(
        extractRefusalCode({ code: 'primary', error_code: 'secondary' }),
      ).toBe('primary');
      expect(
        extractRefusalCode({ code: '', error_code: 'secondary' }),
      ).toBe('secondary');
      expect(extractRefusalCode({ error_code: 'secondary' })).toBe('secondary');
      expect(extractRefusalCode({})).toBeNull();
      expect(extractRefusalCode(null)).toBeNull();
      expect(extractRefusalCode('string')).toBeNull();
      expect(extractRefusalCode(['array'])).toBeNull();
    });
  });

  describe('extractApiErrorDetails', () => {
    it('preserves all 8 allowlisted fields and drops raw error text and unknown keys', () => {
      const body = {
        error: 'sensitive raw server error text',
        secret_debug: 'should-be-dropped',
        cooldown_until: '2027-01-03T00:00:00Z',
        secondary_challenge_id: 'chal-1',
        secondary_methods: ['totp', 'phone'],
        webauthn_purpose: 'account.password_change_secondary',
        backup_emails: [{ id: 'b1', masked_email: 'b***@example.test' }],
        phone_mfa: { masked_destination: '+******5678', routes: ['text'] },
        retry_after: '30',
        portal_url: 'https://api.example.test/recovery/',
      };

      const details = extractApiErrorDetails(body);
      expect(details).toEqual({
        cooldown_until: '2027-01-03T00:00:00Z',
        secondary_challenge_id: 'chal-1',
        secondary_methods: ['totp', 'phone'],
        webauthn_purpose: 'account.password_change_secondary',
        backup_emails: [{ id: 'b1', masked_email: 'b***@example.test' }],
        phone_mfa: { masked_destination: '+******5678', routes: ['text'] },
        retry_after: '30',
        portal_url: 'https://api.example.test/recovery/',
      });
      expect(details).not.toHaveProperty('error');
      expect(details).not.toHaveProperty('secret_debug');
    });

    it('maps cooldown_ends_at to cooldown_until and preserves phone_mfa: null', () => {
      expect(
        extractApiErrorDetails({
          cooldown_ends_at: '2027-01-05T00:00:00Z',
          phone_mfa: null,
        }),
      ).toEqual({
        cooldown_until: '2027-01-05T00:00:00Z',
        phone_mfa: null,
      });
    });

    it('returns undefined for non-objects, arrays, or bodies with no valid allowlisted fields', () => {
      expect(extractApiErrorDetails(null)).toBeUndefined();
      expect(extractApiErrorDetails([])).toBeUndefined();
      expect(extractApiErrorDetails({ error: 'raw only' })).toBeUndefined();
      expect(
        extractApiErrorDetails({
          secondary_methods: ['invalid'],
          backup_emails: [{ id: 123 }],
          phone_mfa: { masked_destination: 'bad', routes: ['text'] },
        }),
      ).toBeUndefined();
    });
  });

  describe('response and continuation schemas', () => {
    it('parses continuation token pairs', () => {
      expect(
        parseContinuationTokenPair({
          access_token: 'acc-1',
          refresh_token: 'ref-1',
          expires_in: 900,
        }),
      ).toEqual({
        access_token: 'acc-1',
        refresh_token: 'ref-1',
        expires_in: 900,
      });
      expect(
        parseContinuationTokenPair({ access_token: '', refresh_token: 'ref' }),
      ).toBeNull();
      expect(parseContinuationTokenPair({ access_token: 'acc' })).toBeNull();
    });

    it('validates SendSecondaryMFAResponseSchema', () => {
      expect(
        SendSecondaryMFAResponseSchema.safeParse({
          sent: true,
          method: 'phone',
          expires_at: '2027-01-02T03:00:00Z',
          retry_after: '60',
        }).success,
      ).toBe(true);
      expect(
        SendSecondaryMFAResponseSchema.safeParse({
          sent: false,
          method: 'phone',
          expires_at: '2027-01-02T03:00:00Z',
          retry_after: '60',
        }).success,
      ).toBe(false);
    });

    it('validates ForgotPasswordSendCodeResponseSchema', () => {
      expect(
        ForgotPasswordSendCodeResponseSchema.safeParse({
          challenge_id: 'fc-1',
          masked_email: 'u***@example.test',
          expires_at: '2027-01-02T03:00:00Z',
        }).success,
      ).toBe(true);
      expect(
        ForgotPasswordSendCodeResponseSchema.safeParse({
          challenge_id: 'fc-1',
        }).success,
      ).toBe(false);
    });

    it('validates BeginPrimaryEmailChangeResponseSchema', () => {
      expect(
        BeginPrimaryEmailChangeResponseSchema.safeParse({
          change_id: 'chg-1',
          new_email: 'new@example.test',
          expires_at: '2027-01-02T03:00:00Z',
        }).success,
      ).toBe(true);
      expect(
        BeginPrimaryEmailChangeResponseSchema.safeParse({
          change_id: 'chg-1',
        }).success,
      ).toBe(true);
      expect(
        BeginPrimaryEmailChangeResponseSchema.safeParse({}).success,
      ).toBe(false);
    });

    it('validates ConfirmPrimaryEmailChangeResponseSchema', () => {
      expect(
        ConfirmPrimaryEmailChangeResponseSchema.safeParse({
          email: 'new@example.test',
          email_verified: true,
          access_token: 'a',
          refresh_token: 'r',
          expires_in: 600,
        }).success,
      ).toBe(true);
      expect(
        ConfirmPrimaryEmailChangeResponseSchema.safeParse({
          access_token: '',
        }).success,
      ).toBe(false);
    });
  });

  describe('parseRetryAfterTimestampMs', () => {
    it('parses RFC 3339 timestamps and numeric seconds', () => {
      const nowMs = Date.UTC(2027, 0, 2, 0, 0, 0);
      expect(parseRetryAfterTimestampMs('2027-01-02T00:01:30Z', nowMs)).toBe(
        nowMs + 90_000,
      );
      expect(parseRetryAfterTimestampMs('45', nowMs)).toBe(nowMs + 45_000);
      expect(parseRetryAfterTimestampMs(' 1.5 ', nowMs)).toBe(nowMs + 1_500);
      expect(parseRetryAfterTimestampMs('0', nowMs)).toBe(nowMs);
    });

    it('returns null for invalid, empty, or null values', () => {
      expect(parseRetryAfterTimestampMs(null)).toBeNull();
      expect(parseRetryAfterTimestampMs(undefined)).toBeNull();
      expect(parseRetryAfterTimestampMs('')).toBeNull();
      expect(parseRetryAfterTimestampMs('   ')).toBeNull();
      expect(parseRetryAfterTimestampMs('not-a-date')).toBeNull();
    });
  });
});
