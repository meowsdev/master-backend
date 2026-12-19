import { NotificationsService } from './notifications.service';

function build(onlineIds: string[] = []) {
  const prisma = {
    notification: {
      create: jest.fn().mockResolvedValue({
        id: 'n1',
        title: 'Order #AB12CD: your "Hold" request was approved.',
        body: null,
        createdAt: new Date(),
      }),
      count: jest.fn().mockResolvedValue(3),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const events = { publishToUser: jest.fn<void, [string, string, unknown]>() };
  const presence = {
    isUserOnline: (userId: string) => onlineIds.includes(userId),
    onlineUserIds: (ids: string[]) =>
      new Set(ids.filter((id) => onlineIds.includes(id))),
  };
  const push = { sendToUser: jest.fn().mockResolvedValue(undefined) };
  return {
    prisma,
    events,
    push,
    service: new NotificationsService(prisma as never, events, presence, push),
  };
}

describe('NotificationsService', () => {
  it('writes the notification and tells the person live', async () => {
    const { service, prisma, events } = build();
    await service.notify({
      userId: 'u1',
      type: 'STATUS_REQUEST',
      title: 'Order #AB12CD: your "Hold" request was approved.',
      body: '  ',
      orderId: 'o1',
    });
    expect(prisma.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          userId: 'u1',
          type: 'STATUS_REQUEST',
          title: 'Order #AB12CD: your "Hold" request was approved.',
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

  it('asks the browser to show it when the person has no app open', async () => {
    const { service, push } = build([]);
    await service.notify({ userId: 'u1', type: 'ORDER', title: 'Order taken' });
    expect(push.sendToUser).toHaveBeenCalledWith('u1', {
      title: 'Order #AB12CD: your "Hold" request was approved.',
      body: undefined,
      tag: 'notification-n1',
    });
  });

  it('sends no push while their app is open: the page shows it itself', async () => {
    const { service, push } = build(['u1']);
    await service.notify({ userId: 'u1', type: 'ORDER', title: 'Order taken' });
    expect(push.sendToUser).not.toHaveBeenCalled();
  });
});
