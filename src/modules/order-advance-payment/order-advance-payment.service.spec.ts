import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { OrderAdvancePaymentService } from './order-advance-payment.service';

const CLIENT = { id: 'client-user', role: 'CLIENT' as const };

function build(overrides: Record<string, unknown> = {}, updateCount = 1) {
  const order = {
    id: 'o1',
    orderStatus: 'IN_PROGRESS',
    totalPrice: 3700,
    dueAmount: 3700,
    advancePaid: 0,
    client: { userId: CLIENT.id },
    ...overrides,
  };
  const tx = {
    order: { updateMany: jest.fn().mockResolvedValue({ count: updateCount }) },
    orderAdvancePayment: { create: jest.fn() },
    // Money arriving on an order already completed goes to the partner's wallet (wallet-ledger).
    partnerProfile: {
      update: jest.fn().mockResolvedValue({ walletBalance: 0 }),
    },
    walletCredit: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(order) },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const gateway = {
    charge: jest.fn().mockResolvedValue({ success: true, transactionId: 'T1' }),
  };
  return {
    service: new OrderAdvancePaymentService(prisma as never, gateway),
    tx,
    gateway,
  };
}

describe('OrderAdvancePaymentService', () => {
  it('lets only the order client pay', async () => {
    const { service } = build();
    await expect(
      service.pay(
        'o1',
        { amount: 500, method: 'BKASH' },
        { id: 'other', role: 'CLIENT' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses an advance on a CANCELLED order', async () => {
    const { service, gateway } = build({ orderStatus: 'CANCELLED' });
    await expect(
      service.pay('o1', { amount: 500, method: 'BKASH' }, CLIENT),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(gateway.charge).not.toHaveBeenCalled();
  });

  // Owner, 2026-12-17: paying early is what puts the job ahead of the queue, so it starts at the confirmation.
  it('takes an advance on an order the client has just confirmed (PENDING)', async () => {
    const { service, tx } = build({ orderStatus: 'PENDING' });
    await expect(
      service.pay('o1', { amount: 1000, method: 'BKASH' }, CLIENT),
    ).resolves.toEqual({ advancePaid: 1000, dueAmount: 2700 });
    expect(tx.order.updateMany).toHaveBeenCalled();
  });

  it('never takes money on an order still waiting for a partner to be arranged', async () => {
    for (const order of [
      { orderStatus: 'PENDING', isOnHold: true },
      // Placed where no partner works: the same hold, with the day it happened.
      { orderStatus: 'PENDING', isOnHold: true, unservedAt: new Date() },
    ]) {
      const { service, gateway, tx } = build(order);
      await expect(
        service.pay('o1', { amount: 500, method: 'BKASH' }, CLIENT),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(gateway.charge).not.toHaveBeenCalled();
      expect(tx.order.updateMany).not.toHaveBeenCalled();
    }
  });

  describe('an order whose price is not set yet', () => {
    const pricePending = {
      orderStatus: 'PENDING',
      isPricePending: true,
      totalPrice: 0,
      dueAmount: 0,
    };

    it('takes the advance and keeps the due at 0, never below it', async () => {
      const { service, tx } = build(pricePending);
      await expect(
        service.pay('o1', { amount: 300, method: 'BKASH' }, CLIENT),
      ).resolves.toEqual({ advancePaid: 300, dueAmount: 0 });
      expect(tx.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          // Not PAID: nothing is settled while the bill is unknown.
          data: expect.objectContaining({
            dueAmount: 0,
            paymentStatus: 'PARTIAL',
          }),
        }),
      );
    });

    it("refuses more than the admin's limit for an order with no price", async () => {
      const { service, gateway } = build(pricePending);
      await expect(
        service.pay('o1', { amount: 99999, method: 'BKASH' }, CLIENT),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(gateway.charge).not.toHaveBeenCalled();
    });
  });

  it('refuses more than what is due and never charges', async () => {
    const { service, gateway } = build();
    await expect(
      service.pay('o1', { amount: 4000, method: 'BKASH' }, CLIENT),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(gateway.charge).not.toHaveBeenCalled();
  });

  it('lowers the due by exactly the amount and records the payment', async () => {
    const { service, tx } = build();
    const result = await service.pay(
      'o1',
      { amount: 1000, method: 'NAGAD' },
      CLIENT,
    );
    expect(result).toEqual({ advancePaid: 1000, dueAmount: 2700 });
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          dueAmount: 2700,
          paymentStatus: 'PARTIAL',
        }),
      }),
    );
    expect(tx.orderAdvancePayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amount: 1000,
        method: 'NAGAD',
        totalAtPayment: 3700,
        dueAfter: 2700,
      }),
    });
  });

  it('marks the order paid when the advance covers everything', async () => {
    const { service, tx } = build();
    await service.pay('o1', { amount: 3700, method: 'CARD' }, CLIENT);
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ dueAmount: 0, paymentStatus: 'PAID' }),
      }),
    );
  });

  it('conflicts when the order changed while paying', async () => {
    const { service } = build({}, 0);
    await expect(
      service.pay('o1', { amount: 500, method: 'BKASH' }, CLIENT),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  /*
   * An order marked Complete that still owes (owner, 2026-12-13).
   *
   * The admin's status box used to complete an order without taking the client's payment, and the bill then
   * had nowhere to be paid: this service refused every completed order outright. It is refused at the source
   * now, but the orders already in that state must still be payable — and the money has to reach the partner,
   * because the settlement that normally credits it already happened without it.
   */
  describe('an order completed with money still owed', () => {
    const completedWithDue = {
      orderStatus: 'COMPLETED',
      dueAmount: 2500,
      totalPrice: 2500,
      partnerId: 'p1',
    };

    it('lets the client pay it off', async () => {
      const { service, tx } = build(completedWithDue);
      await service.pay('o1', { amount: 2500, method: 'BKASH' }, CLIENT);
      expect(tx.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            dueAmount: 0,
            paymentStatus: 'PAID',
          }),
        }),
      );
    });

    it('passes that money to the partner, with no second commission', async () => {
      const { service, tx } = build(completedWithDue);
      await service.pay('o1', { amount: 2500, method: 'BKASH' }, CLIENT);
      expect(tx.partnerProfile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'p1' },
          data: { walletBalance: { increment: 2500 } },
        }),
      );
      // The whole amount is the partner's: the commission left the wallet when the order was completed.
      expect(tx.walletCredit.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          partnerId: 'p1',
          orderId: 'o1',
          amount: 2500,
        }),
      });
    });

    it('does not touch the wallet on an order that is still running', async () => {
      const { service, tx } = build({ partnerId: 'p1' });
      await service.pay('o1', { amount: 1000, method: 'BKASH' }, CLIENT);
      // A running order is credited once, at its settlement; crediting here would pay it twice.
      expect(tx.partnerProfile.update).not.toHaveBeenCalled();
      expect(tx.walletCredit.create).not.toHaveBeenCalled();
    });

    it('still refuses when a completed order owes nothing', async () => {
      const { service, gateway } = build({
        orderStatus: 'COMPLETED',
        dueAmount: 0,
        partnerId: 'p1',
      });
      await expect(
        service.pay('o1', { amount: 500, method: 'BKASH' }, CLIENT),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(gateway.charge).not.toHaveBeenCalled();
    });
  });
});
