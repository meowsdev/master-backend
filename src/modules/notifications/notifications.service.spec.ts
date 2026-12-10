import { NotificationsService } from './notifications.service';

function build() {
  const prisma = {
    notification: {
      create: jest.fn().mockResolvedValue({ id: 'n1', createdAt: new Date() }),
      count: jest.fn().mockResolvedValue(3),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const events = { publishToUser: jest.fn<void, [string, string, unknown]>() };
  return {
    prisma,
    events,
    service: new NotificationsService(prisma as never, events),
  };
}

describe('NotificationsService', () => {
  it('writes the notification and tells the person live', async () => {
    const { service, prisma, events } = build();
    await service.notify({
      userId: 'u1',
      type: 'STATUS_REQUEST',
      title: 'অর্ডার #AB12CD: আপনার "Hold" অনুরোধ অনুমোদন করা হয়েছে।',
      body: '  ',
      orderId: 'o1',
    });
    expect(prisma.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          userId: 'u1',
          type: 'STATUS_REQUEST',
          title: 'অর্ডার #AB12CD: আপনার "Hold" অনুরোধ অনুমোদন করা হয়েছে।',
          // Only spaces: kept as nothing, so the list shows one clean line.
          body: null,
          orderId: 'o1',
        },
      }),
    );
    expect(events.publishToUser).toHaveBeenCalledWith(
      'u1',
      'notification',
      expect.objectContaining({ id: 'n1' }),
    );
  });

  it('never throws when the write fails: the order it came from is already saved', async () => {
    const { service, prisma } = build();
    prisma.notification.create.mockRejectedValue(new Error('db down'));
    await expect(
      service.notify({ userId: 'u1', type: 'INFO', title: 'x' }),
    ).resolves.toBeNull();
  });

  it('reads only this person’s own unread notifications', async () => {
    const { service, prisma } = build();
    await service.markRead('u1', 'n9');
    expect(prisma.notification.updateMany).toHaveBeenCalledWith({
      where: { id: 'n9', userId: 'u1', readAt: null },
      data: { readAt: expect.any(Date) as Date },
    });
  });

  it('reads everything said about an order when the order is opened', async () => {
    const { service, prisma } = build();
    await service.markOrderRead('u1', 'o1');
    expect(prisma.notification.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', orderId: 'o1', readAt: null },
      data: { readAt: expect.any(Date) as Date },
    });
  });
});
