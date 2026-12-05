import { isGsm7, measureSms, redact, toGatewayNumber } from './sms-text.util';
import { formatDuration, otpSms } from './sms-templates';

describe('toGatewayNumber', () => {
  it.each([
    ['+8801712345678', '8801712345678'],
    ['8801712345678', '8801712345678'],
    ['008801712345678', '8801712345678'],
    ['01712345678', '8801712345678'],
    ['1712345678', '8801712345678'],
    ['+880 1712-345678', '8801712345678'],
    ['01312345678', '8801312345678'],
  ])('%s -> %s', (raw, expected) =>
    expect(toGatewayNumber(raw)).toBe(expected),
  );

  it.each([
    '01212345678',
    '0171234567',
    '017123456789',
    '+14155550100',
    'abc',
    '',
    '+8801712a45678',
  ])('rejects %s', (raw) => {
    expect(toGatewayNumber(raw)).toBeNull();
  });
});

describe('measureSms', () => {
  it('counts plain English as GSM: 160 in one part, then 153 a part', () => {
    expect(measureSms('a'.repeat(160))).toEqual({
      isUnicode: false,
      units: 160,
      segments: 1,
    });
    expect(measureSms('a'.repeat(161))).toEqual({
      isUnicode: false,
      units: 161,
      segments: 2,
    });
    expect(measureSms('a'.repeat(306)).segments).toBe(2);
    expect(measureSms('a'.repeat(307)).segments).toBe(3);
  });

  it('counts the extended characters twice', () => {
    expect(measureSms('{}').units).toBe(4);
    expect(measureSms('a'.repeat(159) + '€').segments).toBe(2);
  });

  it('turns Bangla, emoji, curly quotes, em dashes and ৳ into Unicode: 70 in one part, then 67', () => {
    expect(isGsm7('আপনার কোড')).toBe(false);
    for (const char of ['😀', '’', '—', '৳'])
      expect(measureSms(`Code ${char}`).isUnicode).toBe(true);
    expect(measureSms('ক'.repeat(70))).toEqual({
      isUnicode: true,
      units: 70,
      segments: 1,
    });
    expect(measureSms('ক'.repeat(71)).segments).toBe(2);
  });
});

describe('redact', () => {
  it('hides every copy of each secret', () => {
    expect(redact('Code 123456, again 123456', ['123456'])).toBe(
      'Code ******, again ******',
    );
    expect(redact('nothing', [''])).toBe('nothing');
  });
});

describe('otpSms', () => {
  it('is the owner-approved wording with the real expiry', () => {
    expect(otpSms('SupeerApp', '123456', 180)).toBe(
      'Your SupeerApp OTP is 123456. It expires in 3 minutes. Do not share this code with anyone.',
    );
    expect(formatDuration(60)).toBe('1 minute');
    expect(formatDuration(90)).toBe('90 seconds');
  });

  it('fits one plain SMS, even with a longer brand name', () => {
    expect(measureSms(otpSms('SupeerApp', '123456', 180))).toMatchObject({
      isUnicode: false,
      segments: 1,
    });
    expect(
      measureSms(otpSms('supeer.app Services', '123456', 300)),
    ).toMatchObject({ isUnicode: false, segments: 1 });
  });
});
