import { OrderCreatedSmsService } from './order-created-sms.service';

const ENV = { ...process.env };

function build(client: Record<string, unknown> | null) {
  const prisma = {
    order: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          client === null
            ? null
            : { referenceCode: 'AB12CD', client: { user: client } },
        ),
    },
  };
  const send = jest
    .fn<
      Promise<{ ok: boolean }>,
      [{ purpose: string; to: string; text: string }]
    >()
    .mockResolvedValue({ ok: true });
  const sms = { send };
  return {
    prisma,
    sms,
    service: new OrderCreatedSmsService(prisma as never, sms as never),
  };
}

const client = (over: Record<string, unknown> = {}) => ({
  mobileNumber: '01712345678',
  status: 'ACTIVE',
  isVerified: false,
  _count: { refreshTokens: 0 },
  ...over,
});

describe('OrderCreatedSmsService', () => {
  beforeEach(() => {
    process.env = {
      ...ENV,
      SMS_LINK_URL: 'https://supeer.app',
      SMS_BRAND_NAME: 'SupeerApp',
    };
  });
  afterAll(() => {
    process.env = ENV;
  });

  it('sends to a number nobody has ever verified', async () => {
    const { service, sms } = build(client());
    await service.tellClient('o1');
    expect(sms.send).toHaveBeenCalledWith({
      purpose: 'ORDER_CREATED',
      to: '01712345678',
      text: 'SupeerApp: an order (#AB12CD) has been created for you. Check it here: https://supeer.app',
    });
  });

  it('sends to a verified client who has logged out', async () => {
    const { service, sms } = build(client({ isVerified: true }));
    await service.tellClient('o1');
    expect(sms.send).toHaveBeenCalledTimes(1);
  });

  it('stays quiet for a verified client who is still signed in', async () => {
    const { service, sms } = build(
      client({ isVerified: true, _count: { refreshTokens: 2 } }),
    );
    await service.tellClient('o1');
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('stays quiet for an account staff stopped', async () => {
    const { service, sms } = build(client({ status: 'BANNED' }));
    await service.tellClient('o1');
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('stays quiet when no website address is set, rather than sending a broken link', async () => {
    process.env = { ...ENV, SMS_LINK_URL: '', FRONTEND_ORIGINS: '*' };
    const { service, sms } = build(client());
    await service.tellClient('o1');
    expect(sms.send).not.toHaveBeenCalled();
  });

  it('keeps the message to one plain GSM-7 SMS', async () => {
    const { service, sms } = build(client());
    await service.tellClient('o1');
    const { text } = sms.send.mock.calls[0][0];
    expect(text.length).toBeLessThanOrEqual(160);
    // A currency sign, Bangla or an emoji would make it Unicode: 70 characters a part, so two or three SMS.
    expect(text).toMatch(/^[\x20-\x7E]+$/);
  });

  it('never throws when the order cannot be read: the order itself is already saved', async () => {
    const { service, prisma } = build(client());
    prisma.order.findUnique.mockRejectedValue(new Error('db down'));
    await expect(service.tellClient('o1')).resolves.toBeUndefined();
  });

  it('does nothing for an order that has no client row', async () => {
    const { service, sms } = build(null);
    await service.tellClient('o1');
    expect(sms.send).not.toHaveBeenCalled();
  });
});
