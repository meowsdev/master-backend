import { BadRequestException } from '@nestjs/common';
import { PartnerWalletService } from './partner-wallet.service';

function build(walletBalance: number) {
  const tx = {
    partnerProfile: {
      update: jest.fn().mockResolvedValue({ walletBalance: 0 }),
    },
  };
  const prisma = {
    partnerProfile: {
      findUnique: jest.fn().mockResolvedValue({ id: 'p1', walletBalance }),
    },
    dueCashPayment: { create: jest.fn().mockResolvedValue({ id: 'h1' }) },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const gateway = {
    charge: jest.fn().mockResolvedValue({ success: true, transactionId: 'T' }),
  };
  return {
    service: new PartnerWalletService(prisma as never, gateway, {
      pendingFor: jest.fn().mockResolvedValue(null),
    } as never),
    gateway,
    tx,
    prisma,
  };
}

describe('PartnerWalletService', () => {
  it('reports a negative wallet as a due', async () => {
    const { service } = build(-750);
    expect(await service.summary('u1')).toEqual(
      expect.objectContaining({
        walletBalance: -750,
        dueAmount: 750,
        pendingCash: null,
      }),
    );
  });

  it('reports no due for a positive wallet', async () => {
    const { service } = build(300);
    expect((await service.summary('u1')).dueAmount).toBe(0);
  });

  it('refuses to charge when nothing is due', async () => {
    const { service, gateway } = build(300);
    await expect(service.payDue('u1', 'BKASH')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(gateway.charge).not.toHaveBeenCalled();
  });

  it('charges exactly the due and adds it back to the wallet', async () => {
    const { service, gateway, tx } = build(-750);
    await service.payDue('u1', 'NAGAD');
    expect(gateway.charge).toHaveBeenCalledWith({
      method: 'NAGAD',
      amount: 750,
      orderId: 'wallet-p1',
    });
    expect(tx.partnerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { walletBalance: { increment: 750 } } }),
    );
  });

  it('adds an online payment to the pay history as accepted', async () => {
    const { service, prisma } = build(-750);
    await service.payDue('u1', 'BKASH');
    expect(prisma.dueCashPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        partnerId: 'p1',
        amount: 750,
        method: 'BKASH',
        status: 'CONFIRMED',
      }),
    });
  });

  it('still completes the payment when the history cannot be saved', async () => {
    const { service, prisma } = build(-750);
    prisma.dueCashPayment.create.mockRejectedValue(new Error('db down'));
    await expect(service.payDue('u1', 'CARD')).resolves.toEqual({
      walletBalance: 0,
      dueAmount: 0,
    });
  });
});
