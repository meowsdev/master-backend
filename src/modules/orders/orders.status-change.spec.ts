import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { OrdersService } from './orders.service';

const ORDER = {
  id: 'o1',
  orderStatus: 'IN_PROGRESS',
  isOnHold: false,
  client: { user: { id: 'cust' } },
  partner: { user: { id: 'prov' } },
  specialist: { user: { id: 'tech' } },
};

function build(
  order: Record<string, unknown> = ORDER,
  options: {
    waitingRequest?: boolean;
    request?: Record<string, unknown> | null;
    claimCount?: number;
  } = {},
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
    orderStatusLog: {
      create: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
    orderStatusRequest: {
      findFirst: jest
        .fn()
        .mockResolvedValue(options.waitingRequest ? { id: 'r0' } : null),
      findUnique: jest.fn().mockResolvedValue(options.request ?? null),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ orderId: 'o1' }),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest
        .fn()
        .mockResolvedValue({ count: options.claimCount ?? 1 }),
    },
  };
  const notifier = {
    notifyOrder: jest.fn().mockResolvedValue(undefined),
    notifyUsers: jest.fn(),
    notifyOthers: jest.fn(),
  };
  const service = new OrdersService(
    prisma as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    notifier as never,
  );
  // The status move itself (revisions, commission) is updateStatus, covered elsewhere.
  const updateStatus = jest
    .spyOn(service, 'updateStatus')
    .mockResolvedValue({} as never);
  return { service, prisma, updateStatus, notifier };
}

const admin = { id: 'a', role: 'ADMIN', name: 'Admin' } as never;
const partner = { id: 'prov', role: 'PARTNER', name: 'Prov' } as never;
const specialist = { id: 'tech', role: 'SPECIALIST', name: 'Tech' } as never;

describe("an order's status box", () => {
  it('never writes ACCEPTED or DISPUTED: ACCEPTED means Active, DISPUTED is refused', async () => {
    const pending = build({ ...ORDER, orderStatus: 'PENDING' });
    await pending.service.changeStatus(
      'o1',
      { status: 'ACCEPTED', reason: 'partner took it' },
      admin,
    );
    expect(pending.updateStatus).toHaveBeenCalledWith('o1', {
      orderStatus: 'IN_PROGRESS',
    });

    const { service, updateStatus } = build();
    await expect(
      service.changeStatus(
        'o1',
        { status: 'DISPUTED', reason: 'client complained' },
        admin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it('lets an admin move an active order forward straight away, with the reason logged', async () => {
    for (const status of ['COMPLETED', 'CANCELLED']) {
      const { service, prisma, updateStatus } = build();
      await service.changeStatus(
        'o1',
        { status: status as never, reason: '  started by mistake ' },
        admin,
      );
      expect(updateStatus).toHaveBeenCalledWith('o1', { orderStatus: status });
      expect(prisma.orderStatusLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          changedById: 'a',
          changedByRole: 'ADMIN',
          fromStatus: 'IN_PROGRESS',
          toStatus: status,
          reason: 'started by mistake',
          approvedByName: null,
        }),
      });
    }
  });

  it("turns the partner's and the specialist's cancel and hold into a request: nothing changes", async () => {
    for (const user of [partner, specialist]) {
      for (const change of [
        { status: 'CANCELLED' as never },
        { onHold: true },
      ]) {
        const { service, prisma, updateStatus } = build();
        await service.changeStatus(
          'o1',
          { ...change, reason: 'client away' },
          user,
        );
        expect(prisma.orderStatusRequest.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            orderId: 'o1',
            reason: 'client away',
            toStatus: 'status' in change ? 'CANCELLED' : null,
            onHold: 'onHold' in change,
          }),
        });
        expect(updateStatus).not.toHaveBeenCalled();
        expect(prisma.order.update).not.toHaveBeenCalled();
        expect(prisma.orderStatusLog.create).not.toHaveBeenCalled();
      }
    }
  });

  it('allows one waiting request per order', async () => {
    const { service, prisma } = build(ORDER, { waitingRequest: true });
    await expect(
      service.changeStatus(
        'o1',
        { status: 'CANCELLED', reason: 'client away' },
        partner,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.orderStatusRequest.create).not.toHaveBeenCalled();
  });

  it('lets the partner resume straight away', async () => {
    const { service, prisma } = build({
      ...ORDER,
      isOnHold: true,
      holdReason: 'late',
    });
    await service.changeStatus(
      'o1',
      { onHold: false, reason: 'parts arrived' },
      partner,
    );
    expect(prisma.order.update.mock.calls[0][0].data).toEqual({
      isOnHold: false,
      holdReason: null,
      heldAt: null,
      followUpAt: null,
      followUpByWorker: false,
    });
    expect(prisma.orderStatusRequest.create).not.toHaveBeenCalled();
  });

  it("refuses the partner's other statuses, and everyone else's", async () => {
    {
      const { service, updateStatus } = build();
      await expect(
        service.changeStatus(
          'o1',
          { status: 'COMPLETED', reason: 'because' },
          partner,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      // Back to Pending is refused for everyone, before who is asking matters.
      await expect(
        service.changeStatus(
          'o1',
          { status: 'PENDING', reason: 'because' },
          partner,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(updateStatus).not.toHaveBeenCalled();
    }
    // The order's own client is not here: their cancel is a request now (owner, 2026-12-10), tested below.
    for (const user of [
      { id: 'other-client', role: 'CLIENT' },
      { id: 'm', role: 'MANAGER' },
      { id: 's', role: 'SUPPORT' },
      { id: 'x', role: 'PARTNER' },
    ]) {
      const { service, updateStatus } = build();
      await expect(
        service.changeStatus(
          'o1',
          { status: 'CANCELLED', reason: 'because' },
          user as never,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(updateStatus).not.toHaveBeenCalled();
    }
  });

  it('needs a reason, and exactly one of a status or hold / resume', async () => {
    const { service, updateStatus } = build();
    await expect(
      service.changeStatus('o1', { status: 'CANCELLED', reason: '  ' }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.changeStatus('o1', { reason: 'because' }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.changeStatus(
        'o1',
        { status: 'CANCELLED', onHold: true, reason: 'because' },
        admin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.changeStatus(
        'o1',
        { status: 'IN_PROGRESS', reason: 'because' },
        admin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it('clears a hold when an admin stops the order', async () => {
    const { service, prisma } = build({
      ...ORDER,
      isOnHold: true,
      holdReason: 'late',
    });
    await service.changeStatus(
      'o1',
      { status: 'CANCELLED', reason: 'client cancelled' },
      admin,
    );
    expect(prisma.order.update.mock.calls[0][0].data).toEqual({
      isOnHold: false,
      holdReason: null,
      heldAt: null,
      followUpAt: null,
    });
    expect(prisma.orderStatusLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ wasOnHold: true, isOnHold: false }),
    });
  });

  it('keeps the old status route from cancelling a running order for its partner or specialist', async () => {
    for (const user of [partner, specialist]) {
      const { service, updateStatus } = build();
      await expect(
        service.updateStatusForUser('o1', { orderStatus: 'CANCELLED' }, user),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(updateStatus).not.toHaveBeenCalled();
    }
  });
});

describe('an admin answering a hold / cancel request', () => {
  const cancelRequest = {
    id: 'r1',
    orderId: 'o1',
    requestedById: 'prov',
    requestedByRole: 'PARTNER',
    requestedByName: 'Prov',
    toStatus: 'CANCELLED',
    onHold: false,
    reason: 'client away',
  };
  const holdRequest = {
    ...cancelRequest,
    toStatus: null,
    onHold: true,
    reason: 'parts late',
  };

  it("approving a cancel cancels the order, logged as the partner's change approved by the admin", async () => {
    const { service, prisma, updateStatus } = build(ORDER, {
      request: cancelRequest,
    });
    await service.approveStatusRequest('r1', admin);
    expect(updateStatus).toHaveBeenCalledWith('o1', {
      orderStatus: 'CANCELLED',
    });
    expect(prisma.orderStatusLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        changedById: 'prov',
        changedByRole: 'PARTNER',
        toStatus: 'CANCELLED',
        reason: 'client away',
        approvedByName: 'Admin',
      }),
    });
  });

  it('approving a hold holds the order', async () => {
    const { service, prisma } = build(ORDER, { request: holdRequest });
    await service.approveStatusRequest('r1', admin);
    expect(prisma.order.update.mock.calls[0][0].data).toMatchObject({
      isOnHold: true,
      holdReason: 'parts late',
    });
  });

  it('answers a request only once', async () => {
    const { service, updateStatus } = build(ORDER, {
      request: cancelRequest,
      claimCount: 0,
    });
    await expect(
      service.approveStatusRequest('r1', admin),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it('puts the request back to waiting when the order is no longer running', async () => {
    const { service, prisma, updateStatus } = build(
      { ...ORDER, orderStatus: 'COMPLETED' },
      { request: cancelRequest },
    );
    await expect(
      service.approveStatusRequest('r1', admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updateStatus).not.toHaveBeenCalled();
    expect(prisma.orderStatusRequest.update).toHaveBeenCalledWith({
      where: { id: 'r1' },
      data: expect.objectContaining({ state: 'PENDING' }),
    });
  });

  it('rejecting needs a note and changes nothing on the order', async () => {
    const { service, prisma, updateStatus } = build(ORDER, {
      request: cancelRequest,
    });
    await expect(
      service.rejectStatusRequest('r1', ' ', admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    await service.rejectStatusRequest('r1', 'Finish the work', admin);
    expect(prisma.orderStatusRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'r1', state: 'PENDING' },
      data: expect.objectContaining({
        state: 'REJECTED',
        decisionNote: 'Finish the work',
      }),
    });
    expect(updateStatus).not.toHaveBeenCalled();
    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it('lets only an admin answer', async () => {
    for (const user of [
      partner,
      { id: 'm', role: 'MANAGER' },
      { id: 'cust', role: 'CLIENT' },
    ]) {
      const { service } = build(ORDER, { request: cancelRequest });
      await expect(
        service.approveStatusRequest('r1', user as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.rejectStatusRequest('r1', 'no way', user as never),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('keeps requests away from the client', async () => {
    const { service } = build();
    await expect(
      service.getStatusRequests('o1', {
        id: 'cust',
        role: 'CLIENT',
      } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.getStatusRequests('o1', partner)).resolves.toEqual(
      [],
    );
  });

  it("tells the viewer which history rows are their own, without sending anyone's id", async () => {
    const { service, prisma } = build();
    prisma.orderStatusLog.findMany.mockResolvedValue([
      { id: 'l1', changedById: 'prov', reason: 'Arrived, work started' },
      { id: 'l2', changedById: 'a', reason: 'Partner changed: X' },
    ]);
    expect(await service.getStatusLog('o1', partner)).toEqual([
      { id: 'l1', reason: 'Arrived, work started', isMine: true },
      { id: 'l2', reason: 'Partner changed: X', isMine: false },
    ]);
  });
});

describe("a client's own cancel request", () => {
  const client = { id: 'cust', role: 'CLIENT', name: 'Rahim' } as never;
  const stranger = { id: 'someone', role: 'CLIENT', name: 'Karim' } as never;

  it('is saved as a waiting request, never applied, on a running order and on a pending one', async () => {
    for (const orderStatus of ['IN_PROGRESS', 'ACCEPTED', 'PENDING']) {
      const { service, prisma, updateStatus } = build({
        ...ORDER,
        orderStatus,
      });
      await service.changeStatus(
        'o1',
        { status: 'CANCELLED', reason: 'ordered by mistake' },
        client,
      );
      expect(updateStatus).not.toHaveBeenCalled();
      expect(prisma.orderStatusRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: 'o1',
          requestedById: 'cust',
          requestedByRole: 'CLIENT',
          toStatus: 'CANCELLED',
          onHold: false,
          reason: 'ordered by mistake',
        }),
      });
    }
  });

  it('asks the client nothing about money, whatever they send', async () => {
    const { service, prisma } = build();
    await service.changeStatus(
      'o1',
      {
        status: 'CANCELLED' as never,
        reason: 'not needed any more',
        clientPaid: true,
        paidAmount: 5000,
      } as never,
      client,
    );
    expect(prisma.orderStatusRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientPaid: null,
        clientPaidAmount: null,
      }),
    });
  });

  it('waits for the one already waiting, and is refused on a finished order', async () => {
    const waiting = build(ORDER, { waitingRequest: true });
    await expect(
      waiting.service.changeStatus(
        'o1',
        { status: 'CANCELLED', reason: 'asking again' },
        client,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    const done = build({ ...ORDER, orderStatus: 'COMPLETED' });
    await expect(
      done.service.changeStatus(
        'o1',
        { status: 'CANCELLED', reason: 'want to cancel now' },
        client,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('is refused to a client who is not the one on the order', async () => {
    const { service, prisma } = build();
    await expect(
      service.changeStatus(
        'o1',
        { status: 'CANCELLED', reason: "someone else's order" },
        stranger,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.orderStatusRequest.create).not.toHaveBeenCalled();
  });

  it('is left out of the hour-long auto-approval: staff always decide it', async () => {
    const { service, prisma } = build();
    await service.autoApproveDueRequests();
    expect(prisma.orderStatusRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          requestedByRole: { not: 'CLIENT' },
        }),
      }),
    );
  });
});

/** Owner, 2026-12-10: a status change, a hold and a request each reach the people on the order once. */
describe('status notifications', () => {
  const noticeOf = (notifier: { notifyOrder: jest.Mock }) =>
    notifier.notifyOrder.mock.calls.map(
      ([, notice]: [
        string,
        { to: string[]; text: string; exceptUserId?: string | null },
      ]) => notice,
    );

  it('tells the order when an admin cancels or completes it', async () => {
    const { service, notifier } = build();
    await service.changeStatus(
      'o1',
      { status: 'CANCELLED', reason: 'the client did not want it' },
      admin,
    );
    expect(noticeOf(notifier)[0]).toMatchObject({
      text: 'Order cancelled',
      exceptUserId: 'a',
    });
    expect(noticeOf(notifier)[0].to).toEqual([
      'CLIENT',
      'PARTNER',
      'SPECIALIST',
      'COUNSELOR',
    ]);
  });

  it('tells the order when it is held and when it is resumed', async () => {
    const held = build();
    await held.service.changeStatus(
      'o1',
      { onHold: true, reason: 'the client is not at home' },
      admin,
    );
    expect(noticeOf(held.notifier)[0].text).toBe('Order put on hold');

    const resumed = build({ ...ORDER, isOnHold: true });
    await resumed.service.changeStatus(
      'o1',
      { onHold: false, reason: 'the client has come' },
      admin,
    );
    expect(noticeOf(resumed.notifier)[0].text).toBe('Order resumed');
  });

  it("tells the counselor about a partner's cancel request", async () => {
    const { service, notifier } = build();
    await service.changeStatus(
      'o1',
      { status: 'CANCELLED', reason: 'cannot reach the client' },
      partner,
    );
    expect(noticeOf(notifier)[0]).toMatchObject({
      to: ['COUNSELOR'],
      text: 'Cancel request sent',
    });
  });

  it("tells the workers and the counselor about a client's own cancel request", async () => {
    const { service, notifier } = build();
    await service.changeStatus(
      'o1',
      { status: 'CANCELLED', reason: 'I ordered by mistake' },
      { id: 'cust', role: 'CLIENT' } as never,
    );
    expect(noticeOf(notifier)[0]).toMatchObject({
      to: ['COUNSELOR', 'PARTNER', 'SPECIALIST'],
      text: 'The client asked to cancel the order',
    });
  });
});
