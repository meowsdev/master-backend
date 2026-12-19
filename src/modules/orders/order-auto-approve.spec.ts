import { OrdersService } from './orders.service';
import { OrderExpenseClaimService } from '../order-expense-claim/order-expense-claim.service';
import { AUTO_APPROVER } from './auto-approver';

/*
 * A partner's auto-approval (admin's toggle, off by default): hold / cancel requests and job costs that waited an
 * hour for an admin are approved on their own. Only for partners with the toggle on (the query filters on it).
 */

const NOW = new Date('2026-12-05T12:00:00Z');

describe('auto-approving hold / cancel requests', () => {
  function build(requests: Array<{ id: string }>) {
    const prisma = {
      orderStatusRequest: { findMany: jest.fn().mockResolvedValue(requests) },
    };
    const service = new OrdersService(prisma as never, {} as never);
    const approve = jest
      .spyOn(service, 'approveStatusRequest')
      .mockResolvedValue({});
    return { service, prisma, approve };
  }

  it("looks only at requests an hour old, of partners with auto-approval on, and never a client's", async () => {
    const { service, prisma } = build([]);
    await service.autoApproveDueRequests(NOW);
    expect(prisma.orderStatusRequest.findMany.mock.calls[0][0].where).toEqual({
      state: 'PENDING',
      // A client's own cancel request always waits for staff (owner, 2026-12-10).
      requestedByRole: { not: 'CLIENT' },
      createdAt: { lte: new Date('2026-12-05T11:00:00Z') },
      order: { partner: { autoApproveRequests: true } },
    });
  });

  it('approves them as the auto-approver, and one failure does not stop the rest', async () => {
    const { service, approve } = build([{ id: 'r1' }, { id: 'r2' }]);
    approve.mockRejectedValueOnce(new Error('order no longer running'));
    await expect(service.autoApproveDueRequests(NOW)).resolves.toBe(1);
    expect(approve).toHaveBeenCalledWith('r1', AUTO_APPROVER);
    expect(approve).toHaveBeenCalledWith('r2', AUTO_APPROVER);
  });

  it('saves no user id for the auto-approver', async () => {
    const prisma = {
      orderStatusRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'r1',
          orderId: 'o1',
          toStatus: null,
          onHold: true,
          reason: 'parts late',
          clientPaid: null,
          requestedById: 'prov',
          requestedByRole: 'PARTNER',
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          orderStatus: 'IN_PROGRESS',
          isOnHold: false,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      orderStatusLog: { create: jest.fn() },
    };
    const service = new OrdersService(prisma as never, {} as never);
    await service.approveStatusRequest('r1', AUTO_APPROVER);
    expect(
      prisma.orderStatusRequest.updateMany.mock.calls[0][0].data,
    ).toMatchObject({ decidedById: null, decidedByName: AUTO_APPROVER.name });
    expect(prisma.orderStatusLog.create.mock.calls[0][0].data).toMatchObject({
      approvedByName: AUTO_APPROVER.name,
    });
  });
});

describe('auto-approving job costs', () => {
  const at = (iso: string) => [{ action: 'SUBMITTED', at: iso }];
  function build(claims: Array<Record<string, unknown>>) {
    const prisma = {
      orderExpenseClaim: { findMany: jest.fn().mockResolvedValue(claims) },
    };
    const service = new OrderExpenseClaimService(prisma as never);
    const approve = jest
      .spyOn(service, 'approve')
      .mockResolvedValue({} as never);
    return { service, prisma, approve };
  }

  it('approves, as written, the costs that reached the admin an hour ago', async () => {
    const items = [{ label: 'Capacitor', amount: 650 }];
    const { service, prisma, approve } = build([
      {
        id: 'old',
        items,
        history: at('2026-12-05T10:30:00Z'),
        createdAt: new Date('2026-12-05T10:30:00Z'),
      },
      {
        id: 'new',
        items,
        history: at('2026-12-05T11:30:00Z'),
        createdAt: new Date('2026-12-05T11:30:00Z'),
      },
    ]);
    await expect(service.autoApproveDue(NOW)).resolves.toBe(1);
    expect(approve).toHaveBeenCalledWith('old', { items }, AUTO_APPROVER);
    expect(approve).not.toHaveBeenCalledWith(
      'new',
      expect.anything(),
      expect.anything(),
    );
    expect(prisma.orderExpenseClaim.findMany.mock.calls[0][0].where).toEqual({
      status: 'PENDING',
      order: { partner: { autoApproveRequests: true } },
    });
  });

  it("counts a specialist's costs from when the partner passed them on", async () => {
    const history = [
      { action: 'SUBMITTED', at: '2026-12-05T09:00:00Z' },
      { action: 'PARTNER_ACCEPTED', at: '2026-12-05T11:30:00Z' },
    ];
    const { service, approve } = build([
      {
        id: 'c1',
        items: [],
        history,
        createdAt: new Date('2026-12-05T09:00:00Z'),
      },
    ]);
    await service.autoApproveDue(NOW);
    expect(approve).not.toHaveBeenCalled();
  });
});
