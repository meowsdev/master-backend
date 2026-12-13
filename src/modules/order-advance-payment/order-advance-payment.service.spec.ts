import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { OrderAdvancePaymentService } from './order-advance-payment.service';

const CUSTOMER = { id: 'customer-user', role: 'CUSTOMER' as const };

function build(overrides: Record<string, unknown> = {}, updateCount = 1) {
  const order = {
    id: 'o1',
    orderStatus: 'IN_PROGRESS',
    totalPrice: 3700,
    dueAmount: 3700,
    advancePaid: 0,
    customer: { userId: CUSTOMER.id },
    ...overrides,
  };
  const tx = {
    order: { updateMany: jest.fn().mockResolvedValue({ count: updateCount }) },
    orderAdvancePayment: { create: jest.fn() },
    // Money arriving on an order already completed goes to the provider's wallet (wallet-ledger).
    providerProfile: {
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
  it('lets only the order customer pay', async () => {
    const { service } = build();
    await expect(
      service.pay(
        'o1',
        { amount: 500, method: 'BKASH' },
        { id: 'other', role: 'CUSTOMER' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each(['PENDING', 'CANCELLED'])(
    'refuses an advance on a %s order',
    async (orderStatus) => {
      const { service, gateway } = build({ orderStatus });
      await expect(
        service.pay('o1', { amount: 500, method: 'BKASH' }, CUSTOMER),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(gateway.charge).not.toHaveBeenCalled();
    },
  );

  it('refuses more than what is due and never charges', async () => {
    const { service, gateway } = build();
    await expect(
      service.pay('o1', { amount: 4000, method: 'BKASH' }, CUSTOMER),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(gateway.charge).not.toHaveBeenCalled();
  });

  it('lowers the due by exactly the amount and records the payment', async () => {
    const { service, tx } = build();
    const result = await service.pay(
      'o1',
      { amount: 1000, method: 'NAGAD' },
      CUSTOMER,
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
    await service.pay('o1', { amount: 3700, method: 'CARD' }, CUSTOMER);
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ dueAmount: 0, paymentStatus: 'PAID' }),
      }),
    );
  });

  it('conflicts when the order changed while paying', async () => {
    const { service } = build({}, 0);
    await expect(
      service.pay('o1', { amount: 500, method: 'BKASH' }, CUSTOMER),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  /*
   * An order marked Complete that still owes (owner, 2026-12-13).
   *
   * The admin's status box used to complete an order without taking the customer's payment, and the bill then
   * had nowhere to be paid: this service refused every completed order outright. It is refused at the source
   * now, but the orders already in that state must still be payable — and the money has to reach the provider,
   * because the settlement that normally credits it already happened without it.
   */
  describe('an order completed with money still owed', () => {
    const completedWithDue = {
      orderStatus: 'COMPLETED',
      dueAmount: 2500,
      totalPrice: 2500,
      providerId: 'p1',
    };

    it('lets the customer pay it off', async () => {
      const { service, tx } = build(completedWithDue);
      await service.pay('o1', { amount: 2500, method: 'BKASH' }, CUSTOMER);
      expect(tx.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ dueAmount: 0, paymentStatus: 'PAID' }),
        }),
      );
    });

    it('passes that money to the provider, with no second commission', async () => {
      const { service, tx } = build(completedWithDue);
      await service.pay('o1', { amount: 2500, method: 'BKASH' }, CUSTOMER);
      expect(tx.providerProfile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'p1' },
          data: { walletBalance: { increment: 2500 } },
        }),
      );
      // The whole amount is the provider's: the commission left the wallet when the order was completed.
      expect(tx.walletCredit.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ providerId: 'p1', orderId: 'o1', amount: 2500 }),
      });
    });

    it('does not touch the wallet on an order that is still running', async () => {
      const { service, tx } = build({ providerId: 'p1' });
      await service.pay('o1', { amount: 1000, method: 'BKASH' }, CUSTOMER);
      // A running order is credited once, at its settlement; crediting here would pay it twice.
      expect(tx.providerProfile.update).not.toHaveBeenCalled();
      expect(tx.walletCredit.create).not.toHaveBeenCalled();
    });

    it('still refuses when a completed order owes nothing', async () => {
      const { service, gateway } = build({
        orderStatus: 'COMPLETED',
        dueAmount: 0,
        providerId: 'p1',
      });
      await expect(
        service.pay('o1', { amount: 500, method: 'BKASH' }, CUSTOMER),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(gateway.charge).not.toHaveBeenCalled();
    });
  });
});
