import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { DueCashService } from './due-cash.service';

/** A partner owing `due`, whose latest cash order has this counselor (or none / no order), with cash already waiting. */
function build(options: {
  due: number;
  latestOrder?: { id: string; counselorId: string | null } | null;
  waiting?: number[];
}) {
  const tx = {
    dueCashPayment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    partnerProfile: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ walletBalance: -options.due }),
      update: jest.fn().mockResolvedValue({ walletBalance: 0 }),
    },
  };
  const latest =
    options.latestOrder === undefined
      ? { id: 'o1', counselorId: 'c1' }
      : options.latestOrder;
  const prisma = {
    partnerProfile: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'pp1',
        walletBalance: -options.due,
        user: { name: 'Prov' },
      }),
    },
    order: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          latest && { ...latest, referenceCode: `REF-${latest.id}` },
        ),
      findMany: jest.fn().mockResolvedValue([]),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'c1',
        name: 'Counselor One',
        role: 'COUNSELOR',
      }),
      findMany: jest.fn().mockResolvedValue([{ id: 'admin-1' }]),
    },
    dueCashPayment: {
      findMany: jest.fn().mockResolvedValue(
        (options.waiting ?? []).map((amount, index) => ({
          id: `w${index}`,
          amount,
          createdAt: new Date(),
          order: null,
        })),
      ),
      create: jest.fn().mockResolvedValue({ id: 'pay1' }),
      findUnique: jest.fn(),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const events = { publishToUser: jest.fn() };
  return {
    service: new DueCashService(prisma as never, events),
    prisma,
    tx,
    events,
  };
}

describe('DueCashService (cash due payments, owner 2026-12-09)', () => {
  it('lets the partner send any amount up to the due, less cash already waiting', async () => {
    const { service } = build({ due: 500, waiting: [100] });
    expect(await service.myCash('u1')).toEqual(
      expect.objectContaining({
        maxAmount: 400,
        receiver: expect.objectContaining({ id: 'c1' }),
      }),
    );
  });

  it('takes a part payment and sends it to the counselor of the latest cash order, recorded on that order', async () => {
    const { service, prisma, events } = build({ due: 500 });
    await service.pay('u1', 200);
    expect(prisma.dueCashPayment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          partnerId: 'pp1',
          orderId: 'o1',
          amount: 200,
          receiverId: 'c1',
        },
      }),
    );
    expect(events.publishToUser).toHaveBeenCalledWith(
      'c1',
      'dueCashRequest',
      expect.objectContaining({ amount: 200, referenceCode: 'REF-o1' }),
    );
  });

  it('refuses more than the due less what is waiting', async () => {
    const { service } = build({ due: 500, waiting: [300] });
    await expect(service.pay('u1', 250)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('goes to the admins when there is no counselor (or no cash order)', async () => {
    const { service, prisma, events } = build({ due: 500, latestOrder: null });
    await service.pay('u1', 500);
    expect(prisma.dueCashPayment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ orderId: null, receiverId: null }),
      }),
    );
    expect(events.publishToUser).toHaveBeenCalledWith(
      'admin-1',
      'dueCashRequest',
      expect.anything(),
    );
  });

  describe('accepting', () => {
    const payment = (receiverId: string | null) => ({
      id: 'pay1',
      partnerId: 'pp1',
      amount: 3000,
      receiverId,
      order: { referenceCode: 'REF' },
      partner: { userId: 'prov-user' },
    });

    it("lets the order's counselor accept; the due goes down and the partner is told", async () => {
      const { service, prisma, tx, events } = build({ due: 5000 });
      prisma.dueCashPayment.findUnique.mockResolvedValue(payment('c1'));
      expect(
        await service.decide({ id: 'c1', role: 'COUNSELOR' }, 'pay1', true),
      ).toEqual({ id: 'pay1', status: 'CONFIRMED', credited: 3000 });
      expect(tx.dueCashPayment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'CONFIRMED',
            reviewedById: 'c1',
          }),
        }),
      );
      expect(tx.partnerProfile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { walletBalance: { increment: 3000 } },
        }),
      );
      expect(events.publishToUser).toHaveBeenCalledWith(
        'prov-user',
        'dueCashUpdated',
        expect.objectContaining({ status: 'CONFIRMED' }),
      );
    });

    it('never credits past what is still owed', async () => {
      const { service, prisma } = build({ due: 1000 });
      prisma.dueCashPayment.findUnique.mockResolvedValue(payment('c1'));
      expect(
        (await service.decide({ id: 'admin', role: 'ADMIN' }, 'pay1', true))
          .credited,
      ).toBe(1000);
    });

    it('refuses another counselor', async () => {
      const { service, prisma } = build({ due: 5000 });
      prisma.dueCashPayment.findUnique.mockResolvedValue(payment('c1'));
      await expect(
        service.decide({ id: 'c2', role: 'COUNSELOR' }, 'pay1', true),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('a rejection leaves the wallet alone; an answered one cannot be answered again', async () => {
      const { service, prisma, tx } = build({ due: 5000 });
      prisma.dueCashPayment.findUnique.mockResolvedValue(payment('c1'));
      await service.decide({ id: 'c1', role: 'COUNSELOR' }, 'pay1', false);
      expect(tx.partnerProfile.update).not.toHaveBeenCalled();
      tx.dueCashPayment.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.decide({ id: 'c1', role: 'COUNSELOR' }, 'pay1', true),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
