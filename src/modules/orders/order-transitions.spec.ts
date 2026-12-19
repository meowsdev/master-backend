import { BadRequestException } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import {
  assertOrderMove,
  holdProblem,
  orderMoveContext,
  orderMoveProblem,
} from './order-transitions';
import { OrdersService } from './orders.service';

const { PENDING, ACCEPTED, IN_PROGRESS, COMPLETED, CANCELLED, DISPUTED } =
  OrderStatus;

describe('which way an order may move', () => {
  it('goes forward: Pending to Active or Cancel, Active to Complete or Cancel', () => {
    expect(orderMoveProblem(PENDING, IN_PROGRESS)).toBeNull();
    expect(orderMoveProblem(PENDING, CANCELLED)).toBeNull();
    expect(orderMoveProblem(IN_PROGRESS, COMPLETED)).toBeNull();
    expect(orderMoveProblem(IN_PROGRESS, CANCELLED)).toBeNull();
    // Old orders: ACCEPTED is Active.
    expect(orderMoveProblem(ACCEPTED, COMPLETED)).toBeNull();
    expect(orderMoveProblem(PENDING, ACCEPTED)).toBeNull();
  });

  it('never goes back to Pending, from anywhere', () => {
    for (const from of [
      ACCEPTED,
      IN_PROGRESS,
      COMPLETED,
      CANCELLED,
      DISPUTED,
    ]) {
      expect(orderMoveProblem(from, PENDING)).toMatch(/Pending/);
    }
  });

  it('treats Cancel and Complete as final; a completed order reopens only as a revision', () => {
    for (const to of [IN_PROGRESS, COMPLETED])
      expect(orderMoveProblem(CANCELLED, to)).not.toBeNull();
    for (const to of [IN_PROGRESS, CANCELLED])
      expect(orderMoveProblem(COMPLETED, to)).not.toBeNull();
    expect(
      orderMoveProblem(COMPLETED, IN_PROGRESS, { isRevisionReopen: true }),
    ).toBeNull();
  });

  it('does not complete a pending order', () => {
    expect(orderMoveProblem(PENDING, COMPLETED)).not.toBeNull();
  });

  it('completes a held order only after it is resumed, but may cancel it', () => {
    expect(
      orderMoveProblem(IN_PROGRESS, COMPLETED, { isOnHold: true }),
    ).toMatch(/resume/);
    expect(
      orderMoveProblem(IN_PROGRESS, CANCELLED, { isOnHold: true }),
    ).toBeNull();
  });

  it('does not cancel a revision', () => {
    expect(
      orderMoveProblem(IN_PROGRESS, CANCELLED, { isInRevision: true }),
    ).toMatch(/revision/i);
    expect(
      orderMoveProblem(IN_PROGRESS, COMPLETED, { isInRevision: true }),
    ).toBeNull();
  });

  it('allows staying where it is', () => {
    for (const status of [PENDING, IN_PROGRESS, COMPLETED, CANCELLED])
      expect(orderMoveProblem(status, status)).toBeNull();
  });

  it('throws a bad request for a refused move', () => {
    expect(() => assertOrderMove(COMPLETED, PENDING)).toThrow(
      BadRequestException,
    );
  });

  it('reads hold and revision from the order', () => {
    expect(
      orderMoveContext({
        orderStatus: IN_PROGRESS,
        isOnHold: true,
        revisions: [{ revisionStatus: 'REQUESTED' }],
      }),
    ).toEqual({ isOnHold: true, isInRevision: true, isPricePending: false });
    // A hold left on a finished order does not count.
    expect(
      orderMoveContext({
        orderStatus: COMPLETED,
        isOnHold: true,
        revisions: [{ revisionStatus: 'COMPLETED' }],
      }),
    ).toEqual({ isOnHold: false, isInRevision: false, isPricePending: false });
  });

  it('never completes an order whose price the client has not accepted', () => {
    const context = orderMoveContext({
      orderStatus: IN_PROGRESS,
      isPricePending: true,
    });
    expect(orderMoveProblem(IN_PROGRESS, COMPLETED, context)).toMatch(/price/);
    // Cancelling it is still possible.
    expect(orderMoveProblem(IN_PROGRESS, CANCELLED, context)).toBeNull();
  });
});

describe('the orders service keeps to it, for admins too', () => {
  function build(order: Record<string, unknown>) {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue(order),
        update: jest.fn(),
      },
      serviceRevision: { updateMany: jest.fn() },
      $transaction: jest.fn(),
    };
    return { service: new OrdersService(prisma as never, {} as never), prisma };
  }
  const base = {
    id: 'o1',
    partner: { user: { id: 'prov' } },
    client: { user: { id: 'cust' } },
    revisions: [],
  };

  it('refuses to put an active order back to Pending', async () => {
    const { service, prisma } = build({ ...base, orderStatus: IN_PROGRESS });
    await expect(
      service.updateStatus('o1', { orderStatus: PENDING }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses to change a completed or a cancelled order', async () => {
    for (const orderStatus of [COMPLETED, CANCELLED]) {
      const { service, prisma } = build({ ...base, orderStatus });
      await expect(
        service.updateStatus('o1', { orderStatus: IN_PROGRESS }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    }
  });

  it('refuses to complete a held order and to cancel a revision', async () => {
    const held = build({ ...base, orderStatus: IN_PROGRESS, isOnHold: true });
    await expect(
      held.service.updateStatus('o1', { orderStatus: COMPLETED }),
    ).rejects.toBeInstanceOf(BadRequestException);
    const revision = build({
      ...base,
      orderStatus: IN_PROGRESS,
      revisions: [{ revisionStatus: 'REQUESTED' }],
    });
    await expect(
      revision.service.updateStatus('o1', { orderStatus: CANCELLED }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not bring a cancelled order back by accepting its price', async () => {
    const { service, prisma } = build({ ...base, orderStatus: CANCELLED });
    await expect(service.acceptPrice('o1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.order.update).not.toHaveBeenCalled();
  });
});

/*
 * Digital work with an agreed price is never paused (owner, 2026-12-12, the way Fiverr works): once the price is
 * fixed the deadline clock runs, so the order is either finished or cancelled.
 */
describe('holdProblem', () => {
  it('refuses a hold on digital work whose price is agreed', () => {
    expect(
      holdProblem({ serviceKind: 'DIGITAL', isPricePending: false }),
    ).toContain('hold');
  });

  it('allows it while the digital price is still being agreed', () => {
    expect(
      holdProblem({ serviceKind: 'DIGITAL', isPricePending: true }),
    ).toBeNull();
  });

  it('leaves Home & Field holds alone', () => {
    expect(
      holdProblem({ serviceKind: 'HOME', isPricePending: false }),
    ).toBeNull();
    expect(holdProblem({})).toBeNull();
  });
});
