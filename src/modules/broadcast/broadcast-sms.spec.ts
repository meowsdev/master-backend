import { Logger } from '@nestjs/common';
import {
  BROADCAST_SMS_STATUS,
  buildSmsPlan,
  sendBroadcastSms,
} from './broadcast-sms';

const ENV = { ...process.env };

const smsMock = (balance: number | null, error: string | null = null) => ({
  deliverable: jest.fn((numbers: string[]) => ({
    ok: numbers.filter((number) => number.startsWith('0')),
    invalid: numbers.filter((number) => !number.startsWith('0')).length,
    notInTestList: 0,
  })),
  activeBalance: jest
    .fn()
    .mockResolvedValue({ account: 'A', balance, error, checkedAt: new Date() }),
  send: jest
    .fn()
    .mockResolvedValue({ ok: true, sent: 2, failed: 0, skipped: 0 }),
});

const numbers = ['01711111111', '01722222222'];

describe('buildSmsPlan', () => {
  beforeEach(() => {
    process.env = {
      ...ENV,
      SMS_ENABLED: 'true',
      SMS_A_API_KEY: 'k',
      SMS_A_SENDER_ID: 's',
      SMS_ALLOWED_PURPOSES: 'OTP,BROADCAST',
      SMS_COST_PER_SMS: '0.35',
      SMS_MIN_BALANCE: '100',
      SMS_TEST_NUMBERS: '',
    };
  });
  afterAll(() => {
    process.env = ENV;
  });

  it('works out the cost, what the balance buys, and what is left after', async () => {
    const sms = smsMock(500);
    const plan = await buildSmsPlan(
      sms as never,
      'Short English notice.',
      numbers,
    );
    expect(plan.recipients).toBe(2);
    expect(plan.totalSms).toBe(2);
    expect(plan.totalCost).toBe(0.7);
    expect(plan.affordableSms).toBe(1428);
    expect(plan.balanceAfter).toBe(499.3);
    expect(plan.canSend).toBe(true);
    expect(plan.blockers).toEqual([]);
  });

  it('refuses below the Tk 100 floor, so the login OTP keeps sending', async () => {
    const sms = smsMock(80);
    const plan = await buildSmsPlan(sms as never, 'hello', numbers);
    expect(plan.canSend).toBe(false);
    expect(plan.blockers[0]).toContain('below the Tk 100 floor');
  });

  it('refuses when the send costs more than the balance', async () => {
    const sms = smsMock(100.5);
    // 300 people x 1 part x 0.35 = Tk 105, more than is left.
    const many = Array.from(
      { length: 300 },
      (_, i) => `0171111${String(i).padStart(4, '0')}`,
    );
    const plan = await buildSmsPlan(sms as never, 'hello', many);
    expect(plan.canSend).toBe(false);
    expect(plan.blockers[0]).toContain('costs Tk 105');
  });

  it('refuses when the gateway balance cannot be read', async () => {
    const sms = smsMock(null, 'TIMEOUT');
    const plan = await buildSmsPlan(sms as never, 'hello', numbers);
    expect(plan.canSend).toBe(false);
    expect(plan.blockers[0]).toContain('could not be read');
  });

  it('refuses while broadcast SMS is not switched on', async () => {
    process.env.SMS_ALLOWED_PURPOSES = 'OTP';
    const plan = await buildSmsPlan(smsMock(500) as never, 'hello', numbers);
    expect(plan.blockers[0]).toContain('not switched on');
  });

  it('refuses a message longer than the gateway limit, and says why it is long', async () => {
    process.env.SMS_MAX_SEGMENTS = '3';
    const plan = await buildSmsPlan(
      smsMock(500) as never,
      'ক'.repeat(400),
      numbers,
    );
    expect(plan.canSend).toBe(false);
    expect(plan.blockers[0]).toContain(
      'Bangla costs one SMS per 70 characters',
    );
  });

  it('says so plainly when everyone was dropped by the test-number list', async () => {
    const sms = {
      ...smsMock(500),
      deliverable: jest.fn(() => ({ ok: [], invalid: 0, notInTestList: 3 })),
    };
    const plan = await buildSmsPlan(sms as never, 'hello', numbers);
    expect(plan.canSend).toBe(false);
    expect(plan.blockers[0]).toContain('test numbers');
  });

  it('refuses when no number in the selection is a mobile number', async () => {
    const plan = await buildSmsPlan(smsMock(500) as never, 'hello', ['nope']);
    expect(plan.recipients).toBe(0);
    expect(plan.invalidNumbers).toBe(1);
    expect(plan.blockers).toContain(
      'No valid mobile number in this selection.',
    );
  });
});

describe('sendBroadcastSms', () => {
  const logger = new Logger('test');
  const broadcast = {
    id: 'b1',
    message: 'hello',
    createdAt: new Date('2026-12-19'),
  };

  beforeEach(() => {
    process.env = {
      ...ENV,
      SMS_ENABLED: 'true',
      SMS_A_API_KEY: 'k',
      SMS_A_SENDER_ID: 's',
      SMS_ALLOWED_PURPOSES: 'OTP,BROADCAST',
      SMS_MIN_BALANCE: '100',
      SMS_TEST_NUMBERS: '',
    };
  });
  afterAll(() => {
    process.env = ENV;
  });

  it('sends and reports SENT', async () => {
    const sms = smsMock(500);
    const prisma = { smsLog: { findMany: jest.fn().mockResolvedValue([]) } };
    const status = await sendBroadcastSms(
      { prisma: prisma as never, sms: sms as never, logger },
      broadcast,
      numbers,
    );
    expect(status).toBe(BROADCAST_SMS_STATUS.sent);
    expect(sms.send).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: 'BROADCAST', text: 'hello' }),
    );
  });

  it('reads the balance again before spending, and stops if it fell below the floor', async () => {
    // The admin confirmed the cost five minutes ago; the balance has dropped since.
    const sms = smsMock(50);
    const prisma = { smsLog: { findMany: jest.fn().mockResolvedValue([]) } };
    const status = await sendBroadcastSms(
      { prisma: prisma as never, sms: sms as never, logger },
      broadcast,
      numbers,
    );
    expect(status).toBe(BROADCAST_SMS_STATUS.lowBalance);
    expect(sms.send).not.toHaveBeenCalled();
    expect(sms.activeBalance).toHaveBeenCalledWith(true);
  });

  it('never charges twice for a broadcast a restart interrupted', async () => {
    const sms = smsMock(500);
    const prisma = {
      smsLog: {
        findMany: jest.fn().mockResolvedValue([{ toNumber: '01711111111' }]),
      },
    };
    await sendBroadcastSms(
      { prisma: prisma as never, sms: sms as never, logger },
      broadcast,
      numbers,
    );
    expect(sms.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: ['01722222222'] }),
    );
  });

  it('reports PARTIAL when some numbers failed', async () => {
    const sms = smsMock(500);
    sms.send.mockResolvedValue({ ok: false, sent: 1, failed: 1, skipped: 0 });
    const prisma = { smsLog: { findMany: jest.fn().mockResolvedValue([]) } };
    const status = await sendBroadcastSms(
      { prisma: prisma as never, sms: sms as never, logger },
      broadcast,
      numbers,
    );
    expect(status).toBe(BROADCAST_SMS_STATUS.partial);
  });

  it('reports FAILED when nothing went out', async () => {
    const sms = smsMock(500);
    sms.send.mockResolvedValue({ ok: false, sent: 0, failed: 2, skipped: 0 });
    const prisma = { smsLog: { findMany: jest.fn().mockResolvedValue([]) } };
    const status = await sendBroadcastSms(
      { prisma: prisma as never, sms: sms as never, logger },
      broadcast,
      numbers,
    );
    expect(status).toBe(BROADCAST_SMS_STATUS.failed);
  });
});
