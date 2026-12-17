import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { OrderExpenseClaimService } from './order-expense-claim.service';
import type { Actor } from '../../common/actor';

const PARTNER: Actor = { id: 'partner-user', role: 'PARTNER' };
const SPECIALIST: Actor = { id: 'tech-user', role: 'SPECIALIST' };
const ADMIN: Actor = { id: 'admin-user', role: 'ADMIN' };

type Claim = {
  id: string;
  orderId: string;
  status: string;
  isFromSpecialist: boolean;
  history: unknown[];
  items: unknown[];
};

/** A finished ৳5000 cash job with a specialist, and one claim in `claim`'s state. */
function build(
  claim: Partial<Claim> = {},
  orderOverrides: Record<string, unknown> = {},
) {
  const order = {
    id: 'o1',
    totalPrice: 5000,
    adminCommission: 500,
    commissionRate: 10,
    completedAt: new Date('2026-11-21T10:00:00Z'),
    partnerId: 'pp1',
    partner: { userId: PARTNER.id },
    specialist: { userId: SPECIALIST.id },
    paymentAndTip: { paymentMode: 'CASH' },
    revisions: [],
    ...orderOverrides,
  };
  const stored: Claim = {
    id: 'c1',
    orderId: 'o1',
    status: 'PARTNER_REVIEW',
    isFromSpecialist: true,
    history: [],
    items: [{ label: 'Capacitor', amount: 1200 }],
    ...claim,
  };
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(order) },
    extraChargeRequest: { count: jest.fn().mockResolvedValue(0) },
    orderExpenseClaim: {
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      aggregate: jest.fn().mockResolvedValue({ _sum: { approvedTotal: 0 } }),
      findUnique: jest.fn().mockResolvedValue(stored),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'c1' }),
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: unknown }) =>
          Promise.resolve(data),
        ),
    },
  };
  const moved = () =>
    (
      prisma.orderExpenseClaim.updateMany.mock.calls[0] as [
        { where: { status: string }; data: Record<string, unknown> },
      ]
    )[0];
  const notifier = {
    notifyOrder: jest.fn().mockResolvedValue(undefined),
    notifyUsers: jest.fn(),
    notifyOthers: jest.fn(),
  };
  return {
    service: new OrderExpenseClaimService(
      prisma as never,
      undefined,
      notifier as never,
    ),
    prisma,
    moved,
    notifier,
  };
}

const items = [{ label: 'Capacitor', amount: 1500 }];

describe('who a new claim goes to', () => {
  // Claims are made from the Work Complete / Revision Done / Cancel form now (addAtClose); the old endpoint refuses
  // the partner and the specialist.
  it("sends the specialist's costs to the partner first", async () => {
    const { service } = build();
    await expect(
      service.addAtClose('o1', items, SPECIALIST),
    ).resolves.toMatchObject({
      status: 'PARTNER_REVIEW',
      isFromSpecialist: true,
    });
  });

  it("sends the partner's own costs straight to the admin", async () => {
    const { service } = build();
    await expect(
      service.addAtClose('o1', items, PARTNER),
    ).resolves.toMatchObject({ status: 'PENDING', isFromSpecialist: false });
  });

  it('refuses costs sent later by the partner or the specialist', async () => {
    const { service } = build();
    await expect(
      service.submit('o1', { items }, SPECIALIST),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('the partner reviewing', () => {
  it('changes the amounts, accepts and passes them to the admin, keeping the step in the history', async () => {
    const { service, moved } = build();
    await service.partnerAccept(
      'c1',
      { items, note: 'Market price' },
      PARTNER,
    );
    expect(moved().where.status).toBe('PARTNER_REVIEW');
    expect(moved().data).toEqual(
      expect.objectContaining({
        status: 'PENDING',
        items,
        claimedTotal: 1500,
        partnerNote: 'Market price',
      }),
    );
    expect(moved().data.history).toEqual([
      expect.objectContaining({
        action: 'PARTNER_ACCEPTED',
        byRole: 'PARTNER',
        total: 1500,
      }),
    ]);
  });

  it("sends the specialist's costs back to them", async () => {
    const { service, moved } = build();
    await service.partnerReturn('c1', 'Wrong price', PARTNER);
    expect(moved().data).toEqual(
      expect.objectContaining({
        status: 'RETURNED_TO_SPECIALIST',
        partnerNote: 'Wrong price',
      }),
    );
  });

  it('cannot send back costs they sent themselves (there is no specialist step)', async () => {
    const { service } = build({ isFromSpecialist: false });
    await expect(
      service.partnerReturn('c1', 'x', PARTNER),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('is only for the partner of the order, and only while it waits for them', async () => {
    await expect(
      build().service.partnerAccept('c1', { items }, SPECIALIST),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build({ status: 'PENDING' }).service.partnerAccept(
        'c1',
        { items },
        PARTNER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('cannot go above the bill', async () => {
    const { service } = build();
    await expect(
      service.partnerAccept(
        'c1',
        { items: [{ label: 'Parts', amount: 6000 }] },
        PARTNER,
      ),
    ).rejects.toThrow('more than the order total');
  });
});

describe('the specialist sending again', () => {
  it('changes the amounts and sends them to the partner again', async () => {
    const { service, moved } = build({ status: 'RETURNED_TO_SPECIALIST' });
    await service.resubmit('c1', { items }, SPECIALIST);
    expect(moved().data).toEqual(
      expect.objectContaining({
        status: 'PARTNER_REVIEW',
        items,
        claimedTotal: 1500,
      }),
    );
  });

  it('only for the specialist of the order, and only once it was sent back', async () => {
    await expect(
      build({ status: 'RETURNED_TO_SPECIALIST' }).service.resubmit(
        'c1',
        { items },
        PARTNER,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build({ status: 'PARTNER_REVIEW' }).service.resubmit(
        'c1',
        { items },
        SPECIALIST,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('the admin sending it back', () => {
  it('returns it to the partner with the amounts the admin thinks are right', async () => {
    const { service, moved } = build({ status: 'PENDING' });
    await service.reject(
      'c1',
      { note: 'Too high', items: [{ label: 'Capacitor', amount: 900 }] },
      ADMIN,
    );
    expect(moved().where.status).toBe('PENDING');
    expect(moved().data).toEqual(
      expect.objectContaining({
        status: 'PARTNER_REVIEW',
        claimedTotal: 900,
        reviewNote: 'Too high',
        reviewedById: ADMIN.id,
      }),
    );
    expect(moved().data.history).toEqual([
      expect.objectContaining({
        action: 'ADMIN_RETURNED',
        byRole: 'ADMIN',
        total: 900,
      }),
    ]);
  });

  it('keeps the amounts when the admin only writes a note', async () => {
    const { service, moved } = build({ status: 'PENDING' });
    await service.reject('c1', { note: 'Send a receipt' }, ADMIN);
    expect(moved().data.items).toBeUndefined();
    expect(moved().data.status).toBe('PARTNER_REVIEW');
  });

  it('may be sent back while it is still with the partner (owner, 2026-12-17)', async () => {
    await expect(
      build({ status: 'PARTNER_REVIEW' }).service.reject('c1', {}, ADMIN),
    ).resolves.toBeDefined();
  });

  it('cannot be sent back once it has been decided', async () => {
    await expect(
      build({ status: 'APPROVED' }).service.reject('c1', {}, ADMIN),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

/** Owner, 2026-12-10: every step of a claim reaches the person whose turn it is, in their bell. */
describe('notifications along the chain', () => {
  const noticeOf = (notifier: { notifyOrder: jest.Mock }) =>
    notifier.notifyOrder.mock.calls.map(
      ([, notice]: [string, { to: string[]; text: string; body?: string | null }]) => notice,
    );

  it("tells the partner when the specialist's costs arrive", async () => {
    const { service, notifier } = build();
    await service.addAtClose('o1', items, SPECIALIST);
    expect(noticeOf(notifier)[0]).toMatchObject({ to: ['PARTNER'] });
    expect(noticeOf(notifier)[0].text).toContain('Expense list sent');
  });

  it('tells the specialist when the partner accepts and sends them on', async () => {
    const { service, notifier } = build();
    await service.partnerAccept('c1', { items }, PARTNER);
    expect(noticeOf(notifier)[0].to).toEqual(['SPECIALIST', 'COUNSELOR']);
  });

  it('tells the specialist when the partner sends the costs back', async () => {
    const { service, notifier } = build();
    await service.partnerReturn('c1', 'the price is written too high', PARTNER);
    expect(noticeOf(notifier)[0]).toMatchObject({
      to: ['SPECIALIST'],
      text: 'Expense list sent back',
    });
    expect(noticeOf(notifier)[0].body).toContain('the price is written too high');
  });

  it('tells the partner when the specialist sends them again', async () => {
    const { service, notifier } = build({ status: 'RETURNED_TO_SPECIALIST' });
    await service.resubmit('c1', { items }, SPECIALIST);
    expect(noticeOf(notifier)[0].to).toEqual(['PARTNER']);
  });

  it('tells the partner and the specialist when the admin answers', async () => {
    const { service, notifier } = build({ status: 'PENDING' });
    await service.reject('c1', { note: 'Lower the costs' }, ADMIN);
    expect(noticeOf(notifier)[0].to).toEqual([
      'PARTNER',
      'SPECIALIST',
      'COUNSELOR',
    ]);
  });
});
