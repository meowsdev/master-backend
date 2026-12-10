import { OrderNotifierService } from './order-notifier.service';

const ORDER = {
  referenceCode: 'SUP-1001',
  counselorId: 'counselor-user',
  customer: { userId: 'customer-user' },
  provider: { userId: 'provider-user' },
  technician: { userId: 'technician-user' },
};

function setup(order: unknown = ORDER) {
  const prisma = { order: { findUnique: jest.fn().mockResolvedValue(order) } };
  const notifications = { notify: jest.fn().mockResolvedValue(null) };
  const service = new OrderNotifierService(
    prisma as never,
    notifications as never,
  );
  return { service, prisma, notifications };
}

const titlesOf = (notifications: { notify: jest.Mock }) =>
  notifications.notify.mock.calls.map(
    ([input]: [{ userId: string; title: string }]) => input,
  );

describe('OrderNotifierService', () => {
  it('tells everyone on the order, with the order number in front', async () => {
    const { service, notifications } = setup();
    await service.notifyOrder('o1', {
      to: ['CUSTOMER', 'PROVIDER', 'TECHNICIAN', 'COUNSELOR'],
      text: 'কাজ শুরু হয়েছে',
    });
    expect(
      titlesOf(notifications)
        .map((input) => input.userId)
        .sort(),
    ).toEqual([
      'counselor-user',
      'customer-user',
      'provider-user',
      'technician-user',
    ]);
    expect(titlesOf(notifications)[0].title).toBe(
      'অর্ডার #SUP-1001: কাজ শুরু হয়েছে',
    );
  });

  it('leaves out the person who did it, and anyone told another way', async () => {
    const { service, notifications } = setup();
    await service.notifyOrder('o1', {
      to: ['CUSTOMER', 'PROVIDER', 'TECHNICIAN', 'COUNSELOR'],
      text: 'অর্ডার বাতিল হয়েছে',
      exceptUserId: 'provider-user',
      skipUserIds: ['counselor-user', null],
    });
    expect(
      titlesOf(notifications)
        .map((input) => input.userId)
        .sort(),
    ).toEqual(['customer-user', 'technician-user']);
  });

  it('sends nothing when the order is gone, and never throws', async () => {
    const { service, notifications } = setup(null);
    await expect(
      service.notifyOrder('gone', { to: ['CUSTOMER'], text: 'x' }),
    ).resolves.toBeUndefined();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('swallows a database failure', async () => {
    const prisma = {
      order: { findUnique: jest.fn().mockRejectedValue(new Error('db down')) },
    };
    const notifications = { notify: jest.fn() };
    const service = new OrderNotifierService(
      prisma as never,
      notifications as never,
    );
    await expect(
      service.notifyOrder('o1', { to: ['CUSTOMER'], text: 'x' }),
    ).resolves.toBeUndefined();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('notifyUsers reaches people who are not on the order yet', async () => {
    const { service, notifications } = setup();
    await service.notifyUsers('o1', ['p2-user', 'p2-user', null, 'p3-user'], {
      text: 'নতুন অর্ডারের অফার',
    });
    expect(titlesOf(notifications).map((input) => input.userId)).toEqual([
      'p2-user',
      'p3-user',
    ]);
    expect(titlesOf(notifications)[0].title).toBe(
      'অর্ডার #SUP-1001: নতুন অর্ডারের অফার',
    );
  });

  it('notifyOthers leaves the actor out', async () => {
    const { service, notifications } = setup();
    await service.notifyOthers('o1', 'দাম বদলেছে', 'customer-user');
    expect(titlesOf(notifications).map((input) => input.userId)).not.toContain(
      'customer-user',
    );
  });
});
