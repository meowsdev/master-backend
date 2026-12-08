import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { OrdersService } from './orders.service';

const ORDER = {
  id: 'o1',
  orderStatus: 'IN_PROGRESS',
  customer: { user: { id: 'cust' } },
  provider: { user: { id: 'prov' } },
  technician: { user: { id: 'tech' } },
};

function build(order: Record<string, unknown> = ORDER) {
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...order, ...data })),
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
      await service.setHold('o1', { onHold: true, reason: '  পার্টস দেরি  ' }, user as never);
      const { data } = prisma.order.update.mock.calls[0][0];
      expect(data).toMatchObject({ isOnHold: true, holdReason: 'পার্টস দেরি' });
      expect(data.heldAt).toBeInstanceOf(Date);
      // Only the hold fields: the status is never touched.
      expect(data).not.toHaveProperty('orderStatus');
    }
  });

  it("does not let the order's provider or technician hold directly (they ask an admin)", async () => {
    for (const user of [{ id: 'tech', role: 'TECHNICIAN' }, { id: 'prov', role: 'PROVIDER' }]) {
      const { service, prisma } = build();
      await expect(service.setHold('o1', { onHold: true, reason: 'late' }, user as never)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    }
  });

  it('turns away the customer, other providers and other staff', async () => {
    for (const user of [
      { id: 'cust', role: 'CUSTOMER' },
      { id: 'someone', role: 'PROVIDER' },
      { id: 'other-tech', role: 'TECHNICIAN' },
      { id: 's', role: 'SUPPORT' },
    ]) {
      const { service, prisma } = build();
      await expect(service.setHold('o1', { onHold: true, reason: 'late' }, user as never)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    }
  });

  it('needs a reason to hold', async () => {
    const { service, prisma } = build();
    await expect(service.setHold('o1', { onHold: true, reason: ' ' }, { id: 'a', role: 'ADMIN' } as never)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.setHold('o1', { onHold: true }, { id: 'a', role: 'ADMIN' } as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it('holds only a running order', async () => {
    for (const orderStatus of ['PENDING', 'COMPLETED', 'CANCELLED', 'DISPUTED']) {
      const { service, prisma } = build({ ...ORDER, orderStatus });
      await expect(service.setHold('o1', { onHold: true, reason: 'late' }, { id: 'a', role: 'ADMIN' } as never)).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    }
  });

  it('resumes by clearing the hold and its reason', async () => {
    const { service, prisma } = build({ ...ORDER, orderStatus: 'ACCEPTED', isOnHold: true, holdReason: 'late' });
    await service.setHold('o1', { onHold: false }, { id: 'prov', role: 'PROVIDER' } as never);
    expect(prisma.order.update.mock.calls[0][0].data).toEqual({ isOnHold: false, holdReason: null, heldAt: null, followUpAt: null, followUpByWorker: false });
  });
});
