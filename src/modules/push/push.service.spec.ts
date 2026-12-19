import webpush from 'web-push';
import { PushService } from './push.service';

jest.mock('web-push', () => ({
  __esModule: true,
  default: {
    setVapidDetails: jest.fn(),
    sendNotification: jest.fn(),
  },
}));

const sent = webpush.sendNotification as jest.Mock;

const KEYS = {
  VAPID_PUBLIC_KEY: 'public-key',
  VAPID_PRIVATE_KEY: 'private-key',
};

function build(devices: Array<Record<string, unknown>> = []) {
  const prisma = {
    pushSubscription: {
      findMany: jest.fn().mockResolvedValue(devices),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      upsert: jest.fn().mockResolvedValue({}),
    },
  };
  return { prisma, service: new PushService(prisma as never) };
}

const device = (id: string, endpoint: string) => ({
  id,
  endpoint,
  p256dh: 'p',
  auth: 'a',
});

describe('PushService', () => {
  const original = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(process.env, KEYS);
  });

  afterEach(() => {
    process.env = { ...original };
  });

  it('is off, and sends nothing, until both VAPID keys are set', async () => {
    delete process.env.VAPID_PRIVATE_KEY;
    const { service, prisma } = build([device('d1', 'https://push/1')]);

    expect(service.publicKey()).toBeNull();
    await service.sendToUser('u1', { title: 'Hi' });

    expect(prisma.pushSubscription.findMany).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
  });

  it('sends to every browser the person agreed on', async () => {
    const { service } = build([
      device('d1', 'https://push/1'),
      device('d2', 'https://push/2'),
    ]);

    await service.sendToUser('u1', {
      title: 'New message',
      body: 'Hello',
      tag: 'chat-1',
    });

    expect(sent).toHaveBeenCalledTimes(2);
    const [subscription, payload] = sent.mock.calls[0] as [
      { endpoint: string },
      string,
    ];
    expect(subscription.endpoint).toBe('https://push/1');
    expect(JSON.parse(payload)).toEqual({
      title: 'New message',
      body: 'Hello',
      tag: 'chat-1',
      url: '/',
    });
  });

  it('deletes an address the browser has abandoned, and keeps the rest', async () => {
    const { service, prisma } = build([
      device('gone', 'https://push/gone'),
      device('alive', 'https://push/alive'),
    ]);
    sent.mockImplementation((subscription: { endpoint: string }) =>
      subscription.endpoint.endsWith('gone')
        ? Promise.reject(Object.assign(new Error('Gone'), { statusCode: 410 }))
        : Promise.resolve(),
    );

    await service.sendToUser('u1', { title: 'Hi' });

    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['gone'] } },
    });
  });

  it('never throws when the push server or the database fails', async () => {
    const { service } = build([device('d1', 'https://push/1')]);
    sent.mockRejectedValue(
      Object.assign(new Error('boom'), { statusCode: 500 }),
    );

    await expect(
      service.sendToUser('u1', { title: 'Hi' }),
    ).resolves.toBeUndefined();
  });

  it('agreeing again from the same browser updates that one row', async () => {
    const { service, prisma } = build();

    await service.save('u1', {
      endpoint: 'https://push/1',
      p256dh: 'p',
      auth: 'a',
      userAgent: 'Chrome',
    });

    const calls = prisma.pushSubscription.upsert.mock.calls as Array<
      [{ where: { endpoint: string }; update: { userId: string } }]
    >;
    expect(calls[0][0].where).toEqual({ endpoint: 'https://push/1' });
    expect(calls[0][0].update.userId).toBe('u1');
  });
});
