import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { OrdersService } from './orders.service';

const ORDER = {
  id: 'o1',
  orderStatus: 'IN_PROGRESS',
  client: { user: { id: 'cust' } },
  partner: { user: { id: 'prov' } },
  specialist: { user: { id: 'tech' } },
};

function build(order: Record<string, unknown> = ORDER) {
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve({ ...order, ...data }),
        ),
    },
  };
  return { service: new OrdersService(prisma as never, {} as never), prisma };
}

describe('holding and resuming an order', () => {
  it('lets an admin and a manager hold with a reason', async () => {
    for (const user of [
      { id: 'a', role: 'ADMIN' },
      { id: 'm', role: 'MANAGER' },
    ]) {
      const { service, prisma } = build();
      await service.setHold(
        'o1',
        { onHold: true, reason: '  parts delayed  ' },
        user as never,
      );
      const { data } = prisma.order.update.mock.calls[0][0];
      expect(data).toMatchObject({
        isOnHold: true,
        holdReason: 'parts delayed',
      });
      expect(data.heldAt).toBeInstanceOf(Date);
      // Only the hold fields: the status is never touched.
      expect(data).not.toHaveProperty('orderStatus');
    }
  });

  it("does not let the order's partner or specialist hold directly (they ask an admin)", async () => {
    for (const user of [
      { id: 'tech', role: 'SPECIALIST' },
      { id: 'prov', role: 'PARTNER' },
    ]) {
      const { service, prisma } = build();
      await expect(
        service.setHold('o1', { onHold: true, reason: 'late' }, user as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    }
  });

  it('turns away the client, other partners and other staff', async () => {
    for (const user of [
      { id: 'cust', role: 'CLIENT' },
      { id: 'someone', role: 'PARTNER' },
      { id: 'other-tech', role: 'SPECIALIST' },
      { id: 's', role: 'SUPPORT' },
    ]) {
      const { service, prisma } = build();
      await expect(
        service.setHold('o1', { onHold: true, reason: 'late' }, user as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    }
  });

  it('needs a reason to hold', async () => {
    const { service, prisma } = build();
    await expect(
      service.setHold('o1', { onHold: true, reason: ' ' }, {
        id: 'a',
        role: 'ADMIN',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.setHold('o1', { onHold: true }, {
        id: 'a',
        role: 'ADMIN',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it('holds only a running order', async () => {
    for (const orderStatus of [
      'PENDING',
      'COMPLETED',
      'CANCELLED',
      'DISPUTED',
    ]) {
      const { service, prisma } = build({ ...ORDER, orderStatus });
      await expect(
        service.setHold('o1', { onHold: true, reason: 'late' }, {
          id: 'a',
          role: 'ADMIN',
        } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    }
  });

  it('resumes by clearing the hold and its reason', async () => {
    const { service, prisma } = build({
      ...ORDER,
      orderStatus: 'ACCEPTED',
      isOnHold: true,
      holdReason: 'late',
    });
    await service.setHold('o1', { onHold: false }, {
      id: 'prov',
      role: 'PARTNER',
    } as never);
    expect(prisma.order.update.mock.calls[0][0].data).toEqual({
      isOnHold: false,
      holdReason: null,
      heldAt: null,
      followUpAt: null,
      followUpByWorker: false,
    });
  });
});
