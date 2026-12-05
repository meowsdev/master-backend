// The real sessions service pulls in an ES-module-only JWT package that Jest cannot load; only its type is needed here.
jest.mock('./sessions.service', () => ({
  SessionsService: class SessionsService {},
}));

import { AuthService } from './auth.service';

const sent = {
  code: '654321',
  expiresInSeconds: 180,
  retryAfterSeconds: 300,
  nextAllowedAt: '2026-12-05T10:05:00.000Z',
};

function build(sms?: { send: jest.Mock }) {
  const otp = { send: jest.fn().mockResolvedValue(sent) };
  return {
    service: new AuthService(
      {} as never,
      {} as never,
      otp as never,
      {} as never,
      sms as never,
    ),
    otp,
  };
}

describe('AuthService.requestOtp sends the OTP by SMS', () => {
  const brand = process.env.SMS_BRAND_NAME;
  const expose = process.env.OTP_EXPOSE_CODE;
  beforeAll(() => {
    process.env.SMS_BRAND_NAME = 'SupeerApp';
    // The old test switch must not bring the code back to the browser.
    process.env.OTP_EXPOSE_CODE = 'true';
  });
  afterAll(() => {
    if (brand === undefined) delete process.env.SMS_BRAND_NAME;
    else process.env.SMS_BRAND_NAME = brand;
    if (expose === undefined) delete process.env.OTP_EXPOSE_CODE;
    else process.env.OTP_EXPOSE_CODE = expose;
  });

  it('sends the approved wording with the real expiry, hides the code in logs, and keeps the reply unchanged', async () => {
    const sms = { send: jest.fn().mockResolvedValue({ ok: true }) };
    const { service } = build(sms);
    const reply = await service.requestOtp(
      { phoneNumber: '+8801712345678' },
      '1.2.3.4',
    );

    expect(sms.send).toHaveBeenCalledWith({
      purpose: 'OTP',
      to: '+8801712345678',
      text: 'Your SupeerApp OTP is 654321. It expires in 3 minutes. Do not share this code with anyone.',
      secrets: ['654321'],
    });
    expect(reply).toEqual({
      message: 'OTP sent successfully',
      phoneNumber: '+8801712345678',
      expiresInSeconds: 180,
      retryAfterSeconds: 300,
      nextAllowedAt: sent.nextAllowedAt,
    });
  });

  it('answers without waiting for the SMS gateway', async () => {
    const sms = { send: jest.fn(() => new Promise(() => undefined)) };
    const { service } = build(sms);
    await expect(
      service.requestOtp({ phoneNumber: '+8801712345678' }),
    ).resolves.toMatchObject({ message: 'OTP sent successfully' });
  });

  it('still works without an SMS service (unit tests, or SMS removed)', async () => {
    const { service } = build();
    await expect(
      service.requestOtp({ phoneNumber: '+8801712345678' }),
    ).resolves.toMatchObject({ message: 'OTP sent successfully' });
  });
});

describe('AuthService.technicianLogin (no sign-in without an OTP)', () => {
  const keys = [
    'TECHNICIAN_PASSWORD_LOGIN_ENABLED',
    'TECHNICIAN_DEFAULT_PASSWORD',
  ];
  const saved: Record<string, string | undefined> = {};
  beforeAll(() => keys.forEach((key) => (saved[key] = process.env[key])));
  afterAll(() =>
    keys.forEach((key) =>
      saved[key] === undefined
        ? delete process.env[key]
        : (process.env[key] = saved[key]),
    ),
  );

  it('refuses the shared password while password login is off, even the old default 123456', async () => {
    delete process.env.TECHNICIAN_PASSWORD_LOGIN_ENABLED;
    process.env.TECHNICIAN_DEFAULT_PASSWORD = '123456';
    const { service } = build();
    await expect(
      service.technicianLogin({
        phoneNumber: '+8801844909222',
        password: '123456',
      }),
    ).rejects.toThrow('Password login is turned off');
  });

  it('has no built-in password when it is switched on without one', async () => {
    process.env.TECHNICIAN_PASSWORD_LOGIN_ENABLED = 'true';
    delete process.env.TECHNICIAN_DEFAULT_PASSWORD;
    const { service } = build();
    await expect(
      service.technicianLogin({
        phoneNumber: '+8801844909222',
        password: '123456',
      }),
    ).rejects.toThrow('Password login is turned off');
  });
});
