import { GatewayOutcome, GatewaySendInput } from './fastsms.gateway';
import { SmsService } from './sms.service';

const ENV_KEYS = [
  'SMS_ENABLED',
  'SMS_ACTIVE_ACCOUNT',
  'SMS_A_API_KEY',
  'SMS_A_SENDER_ID',
  'SMS_B_API_KEY',
  'SMS_B_SENDER_ID',
  'SMS_FALLBACK_ENABLED',
  'SMS_ALLOWED_PURPOSES',
  'SMS_TEST_NUMBERS',
];

const OTP_TEXT =
  'Your SupeerApp OTP is 123456. It expires in 3 minutes. Do not share this code with anyone.';

function setup(outcomes: GatewayOutcome[] = []) {
  const created: Array<Record<string, unknown>> = [];
  const prisma = {
    smsLog: {
      createMany: jest.fn(
        ({ data }: { data: Array<Record<string, unknown>> }) =>
          Promise.resolve(created.push(...data)),
      ),
    },
  };
  const gateway = {
    // Typed with the real arguments, so a test can read what each call sent (call[2]).
    send: jest.fn<Promise<GatewayOutcome>, [string, number, GatewaySendInput]>(
      () =>
        Promise.resolve(
          outcomes.shift() ?? { kind: 'UNKNOWN', reason: 'NO_MOCK' },
        ),
    ),
    balance: jest.fn(),
  };
  const service = new SmsService(prisma as never, gateway);
  return { service, gateway, prisma, created };
}

const ok = (msisdn: string, id = 1): GatewayOutcome => ({
  kind: 'REPLIED',
  results: [{ msisdn, status: 0, messageId: String(id) }],
});
const code = (msisdn: string, status: number): GatewayOutcome => ({
  kind: 'REPLIED',
  results: [{ msisdn, status, messageId: null }],
});

describe('SmsService.send', () => {
  const saved: Record<string, string | undefined> = {};
  beforeAll(() => ENV_KEYS.forEach((key) => (saved[key] = process.env[key])));
  afterAll(() =>
    ENV_KEYS.forEach((key) =>
      saved[key] === undefined
        ? delete process.env[key]
        : (process.env[key] = saved[key]),
    ),
  );
  beforeEach(() => {
    Object.assign(process.env, {
      SMS_ENABLED: 'true',
      SMS_ACTIVE_ACCOUNT: 'A',
      SMS_A_API_KEY: 'key-a',
      SMS_A_SENDER_ID: 'sender-a',
      SMS_B_API_KEY: 'key-b',
      SMS_B_SENDER_ID: 'sender-b',
      SMS_FALLBACK_ENABLED: 'true',
      SMS_ALLOWED_PURPOSES: 'OTP',
      SMS_TEST_NUMBERS: '',
    });
  });

  it('sends an OTP through the active account and logs it with the code hidden', async () => {
    const { service, gateway, created } = setup([ok('8801712345678', 42)]);
    const result = await service.send({
      purpose: 'OTP',
      to: '+8801712345678',
      text: OTP_TEXT,
      secrets: ['123456'],
    });

    expect(result).toEqual({ ok: true, sent: 1, failed: 0, skipped: 0 });
    expect(gateway.send).toHaveBeenCalledTimes(1);
    expect(gateway.send.mock.calls[0][2]).toMatchObject({
      account: { name: 'A' },
      numbers: ['8801712345678'],
      text: OTP_TEXT,
      isUnicode: false,
      segments: 1,
    });
    expect(created).toEqual([
      expect.objectContaining({
        purpose: 'OTP',
        toNumber: '8801712345678',
        status: 'SENT',
        account: 'A',
        isFallback: false,
        gatewayStatus: 0,
        gatewayMessageId: '42',
        text: 'Your SupeerApp OTP is ******. It expires in 3 minutes. Do not share this code with anyone.',
      }),
    ]);
  });

  it('sends nothing while SMS is off, and nothing for a purpose that is not switched on', async () => {
    process.env.SMS_ENABLED = 'false';
    const off = setup();
    expect(
      await off.service.send({
        purpose: 'OTP',
        to: '01712345678',
        text: OTP_TEXT,
      }),
    ).toMatchObject({ ok: false, skipped: 1, reason: 'SMS_DISABLED' });
    expect(off.gateway.send).not.toHaveBeenCalled();

    process.env.SMS_ENABLED = 'true';
    const promo = setup();
    expect(
      await promo.service.send({
        purpose: 'PROMO',
        to: '01712345678',
        text: 'Sale',
      }),
    ).toMatchObject({ skipped: 1, reason: 'PURPOSE_NOT_ALLOWED' });
    expect(promo.gateway.send).not.toHaveBeenCalled();
    expect(promo.created[0]).toMatchObject({
      status: 'SKIPPED',
      purpose: 'PROMO',
    });
  });

  it('uses account B when it is the active one', async () => {
    process.env.SMS_ACTIVE_ACCOUNT = 'B';
    const { service, gateway } = setup([ok('8801712345678')]);
    await service.send({ purpose: 'OTP', to: '01712345678', text: OTP_TEXT });
    expect(gateway.send.mock.calls[0][2]).toMatchObject({
      account: { name: 'B', apiKey: 'key-b', senderId: 'sender-b' },
    });
  });

  it('falls back to the other account when the active one has no balance', async () => {
    const { service, gateway, created } = setup([
      code('8801712345678', 1000),
      ok('8801712345678', 7),
    ]);
    const result = await service.send({
      purpose: 'OTP',
      to: '01712345678',
      text: OTP_TEXT,
    });

    expect(result).toMatchObject({ ok: true, sent: 1 });
    expect(gateway.send.mock.calls.map((call) => call[2].account.name)).toEqual(
      ['A', 'B'],
    );
    expect(created).toEqual([
      expect.objectContaining({
        status: 'SENT',
        account: 'B',
        isFallback: true,
        reason: 'after A: 1000 Insufficient Balance',
      }),
    ]);
  });

  it('also falls back when the gateway could not be reached at all', async () => {
    const { service, gateway } = setup([
      { kind: 'NOT_SENT', reason: 'NETWORK ECONNREFUSED' },
      ok('8801712345678'),
    ]);
    expect(
      await service.send({ purpose: 'OTP', to: '01712345678', text: OTP_TEXT }),
    ).toMatchObject({ ok: true });
    expect(gateway.send).toHaveBeenCalledTimes(2);
  });

  it('never repeats a maybe-sent SMS (timeout) on the other account', async () => {
    const { service, gateway, created } = setup([
      { kind: 'UNKNOWN', reason: 'TIMEOUT' },
    ]);
    expect(
      await service.send({ purpose: 'OTP', to: '01712345678', text: OTP_TEXT }),
    ).toMatchObject({ ok: false, failed: 1, reason: 'TIMEOUT' });
    expect(gateway.send).toHaveBeenCalledTimes(1);
    expect(created[0]).toMatchObject({ status: 'FAILED', account: 'A' });
  });

  it('does not fall back for a problem the other account would have too (bad number, DND)', async () => {
    const { service, gateway, created } = setup([code('8801712345678', 110)]);
    expect(
      await service.send({ purpose: 'OTP', to: '01712345678', text: OTP_TEXT }),
    ).toMatchObject({ ok: false, failed: 1 });
    expect(gateway.send).toHaveBeenCalledTimes(1);
    expect(created[0]).toMatchObject({
      status: 'FAILED',
      gatewayStatus: 110,
      reason: '110 Do Not Disturb (DND)',
    });
  });

  it('records both reasons when both accounts fail, and does not fall back when fallback is off', async () => {
    const both = setup([
      code('8801712345678', 1000),
      code('8801712345678', 106),
    ]);
    await both.service.send({
      purpose: 'OTP',
      to: '01712345678',
      text: OTP_TEXT,
    });
    expect(both.created[0]).toMatchObject({
      status: 'FAILED',
      account: 'B',
      isFallback: true,
      reason: '106 Incorrect API Key; after A: 1000 Insufficient Balance',
    });

    process.env.SMS_FALLBACK_ENABLED = 'false';
    const single = setup([code('8801712345678', 1000)]);
    await single.service.send({
      purpose: 'OTP',
      to: '01712345678',
      text: OTP_TEXT,
    });
    expect(single.gateway.send).toHaveBeenCalledTimes(1);
    expect(single.created[0]).toMatchObject({
      status: 'FAILED',
      account: 'A',
      gatewayStatus: 1000,
    });
  });

  it('refuses an OTP that would cost more than one SMS', async () => {
    const { service, gateway } = setup();
    const result = await service.send({
      purpose: 'OTP',
      to: '01712345678',
      text: 'আপনার কোড 123456',
    });
    expect(result).toMatchObject({ failed: 1 });
    expect(result.reason).toMatch(/^OTP_NOT_ONE_SMS/);
    expect(gateway.send).not.toHaveBeenCalled();
  });

  it('skips unusable numbers, sends duplicates once, and keeps to the test numbers', async () => {
    process.env.SMS_TEST_NUMBERS = '01712345678';
    const { service, gateway, created } = setup([ok('8801712345678')]);
    const result = await service.send({
      purpose: 'OTP',
      to: ['01712345678', '+8801712345678', '01812345678', '12345'],
      text: OTP_TEXT,
    });

    expect(result).toEqual({
      ok: true,
      sent: 1,
      failed: 0,
      skipped: 2,
      reason: 'INVALID_NUMBER',
    });
    expect(gateway.send.mock.calls[0][2]).toMatchObject({
      numbers: ['8801712345678'],
    });
    expect(
      created.map((row) => [row.toNumber, row.status, row.reason]),
    ).toEqual(
      expect.arrayContaining([
        ['12345', 'SKIPPED', 'INVALID_NUMBER'],
        ['8801812345678', 'SKIPPED', 'NOT_IN_TEST_NUMBERS'],
        ['8801712345678', 'SENT', null],
      ]),
    );
  });

  it('fails cleanly when the active account has no key, and never throws', async () => {
    process.env.SMS_A_API_KEY = '';
    const missing = setup();
    expect(
      (
        await missing.service.send({
          purpose: 'OTP',
          to: '01712345678',
          text: OTP_TEXT,
        })
      ).reason,
    ).toMatch(/^NO_ACCOUNT/);
    expect(missing.gateway.send).not.toHaveBeenCalled();

    process.env.SMS_A_API_KEY = 'key-a';
    const broken = setup();
    broken.gateway.send.mockRejectedValue(new Error('boom'));
    await expect(
      broken.service.send({
        purpose: 'OTP',
        to: '01712345678',
        text: OTP_TEXT,
      }),
    ).resolves.toMatchObject({ ok: false, reason: 'INTERNAL_ERROR' });

    const noDb = setup([ok('8801712345678')]);
    noDb.prisma.smsLog.createMany.mockRejectedValue(new Error('db down'));
    await expect(
      noDb.service.send({ purpose: 'OTP', to: '01712345678', text: OTP_TEXT }),
    ).resolves.toMatchObject({ ok: true, sent: 1 });
  });
});
