import { BadRequestException, ConflictException } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { AUTO_APPROVER } from './auto-approver';

/*
 * A cash Work Complete waits for an admin like a hold / cancel: the admin checks the bill, tip and costs with the
 * client, may correct them, and approving settles the order once (OrderCompletionService). "Wrong info" warns the
 * requester in Support and counts it.
 */

/** The argument a mock got on its first call (typed, so the checks below stay type-safe). */
const arg = (mock: jest.Mock, index = 0) =>
  (mock.mock.calls as unknown[][])[0][index] as {
    data: Record<string, unknown>;
  } & Record<string, unknown>;

const ADMIN = { id: 'admin-1', role: 'ADMIN' as const, name: 'Karim' };
const REQUEST = {
  id: 'r1',
  orderId: 'o1',
  toStatus: 'COMPLETED',
  onHold: false,
  reason: 'The fan has been fixed',
  clientPaid: true,
  clientPaidAmount: 3000,
  billAmount: 3000,
  tipAmount: 100,
  expenseItems: [{ label: 'Capacitor', amount: 400 }],
  requestedById: 'tech-1',
  requestedByRole: 'SPECIALIST',
  requestedByName: 'Rahim',
};

function build(request: Record<string, unknown> = REQUEST) {
  const tx = {
    user: {
      update: jest.fn(),
      findFirst: jest.fn().mockResolvedValue({ id: 'first-admin' }),
    },
    supportThread: { upsert: jest.fn().mockResolvedValue({ id: 'thread-1' }) },
    supportMessage: { create: jest.fn() },
  };
  const prisma = {
    orderStatusRequest: {
      findUnique: jest.fn().mockResolvedValue(request),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
    order: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'o1',
        orderStatus: 'IN_PROGRESS',
        advancePaid: 500,
        referenceCode: 'SA-1001',
      }),
    },
    orderStatusLog: { create: jest.fn() },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const completion = {
    settleApprovedCompletion: jest.fn().mockResolvedValue({}),
  };
  const service = new OrdersService(
    prisma as never,
    {} as never,
    undefined,
    undefined,
    completion as never,
  );
  return { service, prisma, completion, tx };
}

describe('approving a cash Work Complete', () => {
  it('settles the figures as sent when the admin changes nothing', async () => {
    const { service, completion, prisma, tx } = build();
    await service.approveStatusRequest('r1', ADMIN);
    expect(completion.settleApprovedCompletion).toHaveBeenCalledWith(
      'o1',
      { bill: 3000, tip: 100, expenses: [{ label: 'Capacitor', amount: 400 }] },
      { id: 'tech-1', role: 'SPECIALIST' },
      ADMIN,
    );
    expect(arg(prisma.orderStatusLog.create).data).toMatchObject({
      fromStatus: 'IN_PROGRESS',
      toStatus: 'COMPLETED',
      changedById: 'tech-1',
      approvedByName: 'Karim',
      reason: REQUEST.reason,
      clientPaidAmount: 2500,
    });
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it("settles the admin's corrected figures and writes the change in the history", async () => {
    const { service, completion, prisma } = build();
    await service.approveStatusRequest('r1', ADMIN, {
      billAmount: 2800,
      tipAmount: 0,
      expenses: [],
      note: 'the client said so on the phone',
    });
    expect(arg(completion.settleApprovedCompletion, 1)).toEqual({
      bill: 2800,
      tip: 0,
      expenses: [],
    });
    expect(arg(prisma.orderStatusLog.create).data.reason).toBe(
      `${REQUEST.reason}\nAdmin: Changed: Bill ৳3000 → ৳2800, Tip ৳100 → ৳0, Costs ৳400 → ৳0 · the client said so on the phone`,
    );
  });

  it('flags wrong info: counts it and sends a warning in Support', async () => {
    const { service, prisma, tx } = build();
    await service.approveStatusRequest('r1', ADMIN, {
      billAmount: 2800,
      flagWrongInfo: true,
    });
    expect(arg(prisma.orderStatusRequest.updateMany).data).toMatchObject({
      flaggedWrongInfo: true,
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'tech-1' },
      data: { wrongInfoWarnings: { increment: 1 } },
    });
    expect(tx.supportThread.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { memberId: 'tech-1' } }),
    );
    expect(arg(tx.supportMessage.create).data).toMatchObject({
      threadId: 'thread-1',
      senderId: 'admin-1',
    });
    expect(arg(tx.supportMessage.create).data.text).toContain('SA-1001');
  });

  it('puts the request back to waiting when the settlement fails', async () => {
    const { service, completion, prisma } = build();
    completion.settleApprovedCompletion.mockRejectedValue(
      new BadRequestException(
        'Only an order that is in progress can be completed',
      ),
    );
    await expect(
      service.approveStatusRequest('r1', ADMIN),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.orderStatusRequest.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: {
        state: 'PENDING',
        decidedById: null,
        decidedByName: null,
        decidedAt: null,
        decisionNote: null,
        flaggedWrongInfo: false,
      },
    });
    expect(prisma.orderStatusLog.create).not.toHaveBeenCalled();
  });

  it('approves only once', async () => {
    const { service, completion, prisma } = build();
    prisma.orderStatusRequest.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.approveStatusRequest('r1', ADMIN),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(completion.settleApprovedCompletion).not.toHaveBeenCalled();
  });

  it('is approved by the hour-long auto-approval as sent, with no user id saved', async () => {
    const { service, completion, prisma } = build();
    await service.approveStatusRequest('r1', AUTO_APPROVER);
    expect(arg(completion.settleApprovedCompletion, 1)).toEqual({
      bill: 3000,
      tip: 100,
      expenses: [{ label: 'Capacitor', amount: 400 }],
    });
    expect(arg(prisma.orderStatusRequest.updateMany).data).toMatchObject({
      decidedById: null,
      flaggedWrongInfo: false,
    });
  });
});
