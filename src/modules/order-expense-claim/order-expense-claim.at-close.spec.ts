import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  OrderExpenseClaimService,
  billOf,
} from './order-expense-claim.service';
import { OrderCompletionService } from '../order-completion/order-completion.service';

/*
 * Costs are written in the Work Complete, Revision Done or Cancel form (no later "send costs"): checked before the
 * order closes, then saved as a claim on the usual road to the admin.
 */

const ORDER = {
  id: 'o1',
  orderStatus: 'IN_PROGRESS',
  cancelPaidAmount: null,
  totalPrice: 1000,
  adminCommission: 100,
  commissionRate: 10,
  completedAt: null,
  providerId: 'p1',
  provider: { userId: 'prov' },
  technician: { userId: 'tech' },
  paymentAndTip: null,
  revisions: [],
};

function build(options: { open?: number; approvedSoFar?: number } = {}) {
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(ORDER) },
    orderExpenseClaim: {
      count: jest.fn().mockResolvedValue(options.open ?? 0),
      findFirst: jest.fn().mockResolvedValue(null),
      aggregate: jest.fn().mockResolvedValue({
        _sum: { approvedTotal: options.approvedSoFar ?? 0 },
      }),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve(data)),
    },
    extraChargeRequest: { count: jest.fn().mockResolvedValue(0) },
  };
  return { service: new OrderExpenseClaimService(prisma as never), prisma };
}

const parts = [{ label: 'Capacitor', amount: 200 }];

describe('costs written when closing an order', () => {
  it('are fine within the bill, even before the order is completed', async () => {
    await expect(
      build().service.checkAtClose('o1', parts),
    ).resolves.toBeUndefined();
  });

  it('cannot be more than what the customer pays (the cash paid, on a cancel)', async () => {
    await expect(
      build().service.checkAtClose('o1', parts, 150),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('wait while an earlier claim is still being reviewed', async () => {
    await expect(
      build({ open: 1 }).service.checkAtClose('o1', parts),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("a technician's go to the provider first; a provider's straight to the admin", async () => {
    const tech = build();
    await tech.service.addAtClose('o1', parts, {
      id: 'tech',
      role: 'TECHNICIAN',
    });
    expect(
      tech.prisma.orderExpenseClaim.create.mock.calls[0][0].data,
    ).toMatchObject({
      status: 'PROVIDER_REVIEW',
      isFromTechnician: true,
      claimedTotal: 200,
    });

    const prov = build();
    await prov.service.addAtClose('o1', parts, {
      id: 'prov',
      role: 'PROVIDER',
    });
    expect(
      prov.prisma.orderExpenseClaim.create.mock.calls[0][0].data,
    ).toMatchObject({ status: 'PENDING', isFromTechnician: false });
  });

  it('a cancelled order counts the cash paid as its bill', () => {
    expect(
      billOf({
        orderStatus: 'CANCELLED',
        totalPrice: 1000,
        cancelPaidAmount: 400,
      }),
    ).toBe(400);
    expect(
      billOf({
        orderStatus: 'COMPLETED',
        totalPrice: 1000,
        cancelPaidAmount: null,
      }),
    ).toBe(1000);
  });
});

// Online Work Complete keeps the old road (costs checked, order closed by the customer's payment, then a claim).
// A cash Work Complete sends its costs to the admin inside the request: see order-completion.service.spec.ts.
describe('Work Complete / Revision Done with costs', () => {
  function completion(dueAmount = 0) {
    const expenses = {
      checkAtClose: jest.fn().mockResolvedValue(undefined),
      addAtClose: jest.fn().mockResolvedValue({}),
    };
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({ ...ORDER, dueAmount }),
      },
    };
    const service = new OrderCompletionService(
      prisma as never,
      {} as never,
      expenses as never,
    );
    const order: string[] = [];
    expenses.checkAtClose.mockImplementation(() => order.push('check'));
    expenses.addAtClose.mockImplementation(() => order.push('claim'));
    return { service, expenses, order };
  }

  it('checks the costs, completes, then sends them as a claim', async () => {
    const { service, order } = completion();
    jest
      .spyOn(service as never, 'completeWork')
      .mockImplementation((() => order.push('complete')) as never);
    await service.complete(
      'o1',
      { paymentMode: 'ONLINE', expenses: parts } as never,
      { id: 'prov', role: 'PROVIDER' } as never,
    );
    expect(order).toEqual(['check', 'complete', 'claim']);
  });

  it('a wrong amount stops Work Complete', async () => {
    const { service, expenses } = completion();
    const completeWork = jest
      .spyOn(service as never, 'completeWork')
      .mockResolvedValue({} as never);
    expenses.checkAtClose.mockRejectedValue(
      new BadRequestException('too much'),
    );
    await expect(
      service.complete(
        'o1',
        { paymentMode: 'ONLINE', expenses: parts } as never,
        { id: 'prov', role: 'PROVIDER' } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(completeWork).not.toHaveBeenCalled();
  });

  it('without costs works exactly as before', async () => {
    const { service, expenses } = completion();
    jest.spyOn(service as never, 'completeWork').mockResolvedValue({} as never);
    await service.complete(
      'o1',
      { paymentMode: 'ONLINE' } as never,
      { id: 'prov', role: 'PROVIDER' } as never,
    );
    expect(expenses.checkAtClose).not.toHaveBeenCalled();
    expect(expenses.addAtClose).not.toHaveBeenCalled();
  });

  it('Revision Done takes costs only for extra charges billed in the revision', async () => {
    const { service } = completion(0);
    await expect(
      service.finishRevision(
        'o1',
        {
          reason: 'leak fixed',
          wasQualityIssue: false,
          expenses: parts,
        },
        { id: 'prov', role: 'PROVIDER' } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
