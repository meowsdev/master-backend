import { BadRequestException } from '@nestjs/common';
import { OrdersService } from './orders.service';

/*
 * Hold / cancel: "did the client pay?" On a cancel, the commission (the order's own percent) on the cash paid
 * leaves the partner's wallet once; parts costs written in the form become a claim for the admin. A hold only
 * records the answer. Older apps that do not send the answer behave exactly as before.
 */

const ORDER = {
  id: 'o1',
  orderStatus: 'IN_PROGRESS',
  isOnHold: false,
  partnerId: 'p1',
  commissionRate: 10,
  client: { user: { id: 'cust' } },
  partner: { user: { id: 'prov' } },
  specialist: { user: { id: 'tech' } },
};

const admin = { id: 'a', role: 'ADMIN', name: 'Admin' } as never;
const partner = { id: 'prov', role: 'PARTNER', name: 'Prov' } as never;

function build(
  order: Record<string, unknown> = ORDER,
  request: Record<string, unknown> | null = null,
) {
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve({ ...order, ...data }),
        ),
    },
    orderStatusLog: { create: jest.fn().mockResolvedValue({}) },
    orderStatusRequest: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(request),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const expenses = {
    checkAtClose: jest.fn().mockResolvedValue(undefined),
    addAtClose: jest.fn().mockResolvedValue({}),
  };
  const service = new OrdersService(
    prisma as never,
    {} as never,
    expenses as never,
  );
  const updateStatus = jest
    .spyOn(service, 'updateStatus')
    .mockResolvedValue({} as never);
  return { service, prisma, expenses, updateStatus };
}

const parts = [{ label: 'Capacitor', amount: 200 }];

describe('a partner asking to cancel', () => {
  it('keeps the answer and the costs on the request; nothing is settled yet', async () => {
    const { service, prisma, updateStatus, expenses } = build();
    await service.changeStatus(
      'o1',
      {
        status: 'CANCELLED',
        reason: 'client away',
        clientPaid: true,
        clientPaidAmount: 500,
        expenses: parts,
      } as never,
      partner,
    );
    expect(prisma.orderStatusRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientPaid: true,
        clientPaidAmount: 500,
        expenseItems: parts,
      }),
    });
    expect(expenses.checkAtClose).toHaveBeenCalledWith('o1', parts, 500);
    expect(expenses.addAtClose).not.toHaveBeenCalled();
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it('needs the amount when the client paid', async () => {
    const { service } = build();
    await expect(
      service.changeStatus(
        'o1',
        {
          status: 'CANCELLED',
          reason: 'client away',
          clientPaid: true,
        } as never,
        partner,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('takes no costs when the client paid nothing', async () => {
    const { service } = build();
    await expect(
      service.changeStatus(
        'o1',
        {
          status: 'CANCELLED',
          reason: 'client away',
          clientPaid: false,
          expenses: parts,
        } as never,
        partner,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('from an older app (no answer) is saved as before', async () => {
    const { service, prisma } = build();
    await service.changeStatus(
      'o1',
      { status: 'CANCELLED', reason: 'client away' } as never,
      partner,
    );
    expect(
      prisma.orderStatusRequest.create.mock.calls[0][0].data,
    ).toMatchObject({ clientPaid: null, clientPaidAmount: null });
  });
});

describe('an admin approving the cancel', () => {
  const request = {
    id: 'r1',
    orderId: 'o1',
    requestedById: 'prov',
    requestedByRole: 'PARTNER',
    requestedByName: 'Prov',
    toStatus: 'CANCELLED',
    onHold: false,
    reason: 'client away',
    clientPaid: true,
    clientPaidAmount: 500,
    expenseItems: parts,
  };

  it('cancels with the payment and the costs settled in the same approval, and logs the answer', async () => {
    const { service, prisma, updateStatus, expenses } = build(ORDER, request);
    await service.approveStatusRequest('r1', admin);
    expect(updateStatus).toHaveBeenCalledWith(
      'o1',
      { orderStatus: 'CANCELLED' },
      {
        paidAmount: 500,
        costs: {
          items: parts,
          submittedBy: expect.objectContaining({ id: 'prov' }),
          approvedBy: admin,
        },
      },
    );
    expect(prisma.orderStatusLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientPaid: true,
        clientPaidAmount: 500,
      }),
    });
    // One approval: the costs are not sent for a second review.
    expect(expenses.addAtClose).not.toHaveBeenCalled();
  });

  it('a request from before the question settles nothing', async () => {
    const { service, updateStatus, expenses } = build(ORDER, {
      ...request,
      clientPaid: null,
      clientPaidAmount: null,
      expenseItems: null,
    });
    await service.approveStatusRequest('r1', admin);
    expect(updateStatus).toHaveBeenCalledWith('o1', {
      orderStatus: 'CANCELLED',
    });
    expect(expenses.addAtClose).not.toHaveBeenCalled();
  });

  it('a hold only records the answer', async () => {
    const { service, prisma, updateStatus } = build(ORDER, {
      ...request,
      toStatus: null,
      onHold: true,
      expenseItems: null,
    });
    await service.approveStatusRequest('r1', admin);
    expect(updateStatus).not.toHaveBeenCalled();
    expect(prisma.orderStatusLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        isOnHold: true,
        clientPaid: true,
        clientPaidAmount: 500,
      }),
    });
  });

  it('settles what the admin corrected, and says so in the history', async () => {
    const { service, prisma, updateStatus } = build(ORDER, request);
    const fixed = [{ label: 'Capacitor', amount: 200 }];
    await service.approveStatusRequest('r1', admin, {
      clientPaid: true,
      clientPaidAmount: 3000,
      expenses: fixed,
      note: 'the client called',
    });
    expect(updateStatus).toHaveBeenCalledWith(
      'o1',
      { orderStatus: 'CANCELLED' },
      expect.objectContaining({
        paidAmount: 3000,
        costs: expect.objectContaining({ items: fixed }),
      }),
    );
    const log = prisma.orderStatusLog.create.mock.calls[0][0].data;
    expect(log).toMatchObject({ clientPaid: true, clientPaidAmount: 3000 });
    expect(log.reason).toContain(
      'client away\nAdmin: Changed: Payment ৳500 → ৳3000',
    );
    expect(log.reason).toContain('the client called');
  });

  it('can say the client paid nothing: no commission, no costs', async () => {
    const { service, updateStatus } = build(ORDER, request);
    await service.approveStatusRequest('r1', admin, { clientPaid: false });
    expect(updateStatus).toHaveBeenCalledWith('o1', {
      orderStatus: 'CANCELLED',
    });
  });

  it('rejects a wrong correction before touching the request', async () => {
    const { service, prisma } = build(ORDER, request);
    await expect(
      service.approveStatusRequest('r1', admin, { clientPaid: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.orderStatusRequest.updateMany).not.toHaveBeenCalled();
  });

  it('an empty body approves it as sent, with nothing added to the reason', async () => {
    const { service, prisma } = build(ORDER, request);
    await service.approveStatusRequest('r1', admin, {});
    expect(prisma.orderStatusLog.create.mock.calls[0][0].data.reason).toBe(
      'client away',
    );
  });
});

describe('an admin cancelling directly', () => {
  it('is asked too, and settles what was paid', async () => {
    const { service, updateStatus } = build();
    await service.changeStatus(
      'o1',
      {
        status: 'CANCELLED',
        reason: 'client refused',
        clientPaid: true,
        clientPaidAmount: 300,
      } as never,
      admin,
    );
    expect(updateStatus).toHaveBeenCalledWith(
      'o1',
      { orderStatus: 'CANCELLED' },
      { paidAmount: 300, costs: undefined },
    );
  });

  it('settles nothing when the client paid nothing', async () => {
    const { service, updateStatus } = build();
    await service.changeStatus(
      'o1',
      {
        status: 'CANCELLED',
        reason: 'client refused',
        clientPaid: false,
      } as never,
      admin,
    );
    expect(updateStatus).toHaveBeenCalledWith('o1', {
      orderStatus: 'CANCELLED',
    });
  });

  it('ignores the answer on an order nobody took yet', async () => {
    const { service, updateStatus } = build({
      ...ORDER,
      orderStatus: 'PENDING',
    });
    await service.changeStatus(
      'o1',
      {
        status: 'CANCELLED',
        reason: 'client refused',
        clientPaid: true,
        clientPaidAmount: 300,
      } as never,
      admin,
    );
    expect(updateStatus).toHaveBeenCalledWith('o1', {
      orderStatus: 'CANCELLED',
    });
  });
});

describe('settling a cancelled order', () => {
  function settle(settledCount: number) {
    const tx = {
      order: {
        update: jest
          .fn()
          .mockResolvedValue({ ...ORDER, orderStatus: 'CANCELLED' }),
        updateMany: jest.fn().mockResolvedValue({ count: settledCount }),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ ...ORDER, orderStatus: 'CANCELLED' }),
      },
      partnerProfile: {
        update: jest.fn().mockResolvedValue({ walletBalance: -50 }),
      },
      orderExpenseClaim: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: jest
        .fn()
        .mockImplementation((work: (client: typeof tx) => unknown) => work(tx)),
    };
    const service = new OrdersService(prisma as never, {} as never);
    jest.spyOn(service, 'findOne').mockResolvedValue(ORDER as never);
    return { service, tx };
  }

  it("takes the order's percent of the cash paid from the partner's wallet", async () => {
    const { service, tx } = settle(1);
    await service.updateStatus('o1', { orderStatus: 'CANCELLED' } as never, {
      paidAmount: 500,
    });
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', orderStatus: 'CANCELLED', cancelSettledAt: null },
      data: expect.objectContaining({
        cancelPaidAmount: 500,
        adminCommission: 50,
      }),
    });
    expect(tx.partnerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p1' },
        data: { walletBalance: { increment: -50 } },
      }),
    );
  });

  it('never takes it twice', async () => {
    const { service, tx } = settle(0);
    await service.updateStatus('o1', { orderStatus: 'CANCELLED' } as never, {
      paidAmount: 500,
      costs: { items: parts, submittedBy: partner, approvedBy: admin },
    });
    expect(tx.partnerProfile.update).not.toHaveBeenCalled();
    expect(tx.orderExpenseClaim.create).not.toHaveBeenCalled();
  });

  it('৳5000 paid, ৳1300 parts, 50%: the platform takes ৳1850, the partner keeps ৳1300 + ৳1850', async () => {
    const { service, tx } = settle(1);
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({ ...ORDER, commissionRate: 50 } as never);
    const costs = [
      { label: 'Part A', amount: 500 },
      { label: 'Part B', amount: 800 },
    ];
    await service.updateStatus('o1', { orderStatus: 'CANCELLED' } as never, {
      paidAmount: 5000,
      costs: { items: costs, submittedBy: partner, approvedBy: admin },
    });
    expect(tx.order.updateMany.mock.calls[0][0].data).toMatchObject({
      cancelPaidAmount: 5000,
      adminCommission: 1850,
    });
    expect(tx.partnerProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { walletBalance: { increment: -1850 } },
      }),
    );
    expect(tx.orderExpenseClaim.create.mock.calls[0][0].data).toMatchObject({
      status: 'APPROVED',
      approvedTotal: 1300,
      commissionBefore: 2500,
      commissionAfter: 1850,
      submittedById: 'prov',
      reviewedById: 'a',
    });
  });
});
