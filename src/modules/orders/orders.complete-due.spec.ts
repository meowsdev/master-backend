import { ConflictException } from '@nestjs/common';
import { OrdersService } from './orders.service';

/*
 * Complete means the money is settled (owner, 2026-12-13).
 *
 * `updateStatus` is the admin's status box. It moves the status and takes the partner's commission, but it
 * never takes the client's payment — the button says so. That made it the one way an order could be filed
 * under Complete with the client still owing, and neither the office nor the client could tell it from a
 * finished one.
 *
 * The proper ways of finishing an order (the client's payment, and an admin approving a cash Work Complete)
 * settle the bill inside OrderCompletionService and never come through here, so they must stay untouched.
 */
const ADMIN = { id: 'admin-1', role: 'ADMIN' as const };

const order = (overrides: Record<string, unknown> = {}) => ({
  id: 'o1',
  orderStatus: 'IN_PROGRESS',
  isOnHold: false,
  isPricePending: false,
  dueAmount: 0,
  advancePaid: 2500,
  totalPrice: 2500,
  commissionRate: 10,
  adminCommission: 250,
  partnerId: 'p1',
  completedAt: null,
  revisions: [],
  client: { user: { id: 'cust' } },
  partner: { user: { id: 'prov' } },
  specialist: null,
  ...overrides,
});

function build(row: Record<string, unknown>) {
  const tx = {
    serviceRevision: { updateMany: jest.fn().mockResolvedValue({}) },
    order: {
      update: jest
        .fn()
        .mockImplementation(({ data }) => Promise.resolve({ ...row, ...data })),
    },
    partnerProfile: {
      findUnique: jest.fn().mockResolvedValue({ id: 'p1', walletBalance: 0 }),
      update: jest.fn().mockResolvedValue({}),
    },
    walletCredit: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(row) },
    $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
  };
  const service = new OrdersService(
    prisma as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  );
  return { service, prisma, tx };
}

describe('completing an order from the admin status box', () => {
  it('refuses while the client still owes, and changes nothing', async () => {
    const { service, tx } = build(order({ dueAmount: 2500, advancePaid: 0 }));
    await expect(
      service.updateStatus('o1', { orderStatus: 'COMPLETED' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('says how much is left and where to settle it', async () => {
    const { service } = build(order({ dueAmount: 599, advancePaid: 0 }));
    await expect(
      service.updateStatus('o1', { orderStatus: 'COMPLETED' } as never),
    ).rejects.toThrow(/৳599/);
  });

  it('refuses for one taka as surely as for the whole bill', async () => {
    const { service } = build(order({ dueAmount: 1, advancePaid: 2499 }));
    await expect(
      service.updateStatus('o1', { orderStatus: 'COMPLETED' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('completes an order that owes nothing, as before', async () => {
    const { service, tx } = build(order({ dueAmount: 0 }));
    await service.updateStatus('o1', { orderStatus: 'COMPLETED' } as never);
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ orderStatus: 'COMPLETED' }),
      }),
    );
  });

  it('leaves every other status alone, money due or not', async () => {
    const { service, tx } = build(order({ dueAmount: 2500, advancePaid: 0 }));
    await service.updateStatus('o1', { orderStatus: 'CANCELLED' } as never);
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ orderStatus: 'CANCELLED' }),
      }),
    );
  });
});

/** A sanity check on the actor: the guard is about the money, never about who asks. */
describe('the refusal does not depend on who asks', () => {
  it('refuses an admin exactly as it refuses anyone else', async () => {
    const { service } = build(order({ dueAmount: 100, advancePaid: 0 }));
    await expect(
      service.updateStatusForUser(
        'o1',
        { orderStatus: 'COMPLETED' } as never,
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
