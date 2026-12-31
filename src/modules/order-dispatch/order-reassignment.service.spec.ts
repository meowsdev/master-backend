import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  OrderReassignmentService,
  reassignBlock,
} from './order-reassignment.service';
import { punctualityStats } from '../order-timing/timing-rules';

/*
 * An admin giving a running order (nobody arrived yet) to another partner: ASSIGN moves it at once, OFFER when the
 * new partner accepts. The old partner is removed, and their lateness stays on their record.
 */

const ORDER = {
  id: 'o1',
  referenceCode: 'ABC123',
  partnerId: 'old',
  specialistId: 'tech',
  clientId: 'c1',
  serviceId: 's1',
  isTimed: true,
  orderStatus: 'IN_PROGRESS',
  acceptedAt: new Date('2026-12-04T03:00:00Z'),
  completedAt: null,
  isOnHold: false,
  heldAt: null,
  arrivedAt: null,
  workMinutes: null,
  arrivalShiftMin: 0,
  workShiftMin: 0,
  arrivalDisputedAt: null,
  arrivalDisputeConfirmed: null,
  bookingDetail: null,
  items: [],
  service: { name: 'AC repair', categoryId: 'cat' },
  client: { userId: 'cust-user' },
  partner: {
    userId: 'old-user',
    companyName: 'Old Shop',
    user: { name: 'Old', username: 'old' },
  },
  specialist: { userId: 'tech-user' },
};
const NEW_PARTNER = {
  id: 'new',
  isAvailable: true,
  isBlockedForNegative: false,
  walletBalance: 0,
  isCompanyEmployee: false,
  dueLimit: null,
  companyName: 'New Shop',
  user: {
    id: 'new-user',
    name: 'New',
    username: 'new',
    status: 'ACTIVE',
    isRestricted: false,
    serviceAssignments: [{ id: 'a1' }],
  },
};
const admin = { id: 'admin', name: 'Admin A' };

function build(order: Record<string, unknown> = ORDER) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    platformSetting: {
      findUnique: jest.fn().mockResolvedValue({ partnerDueLimit: 2400 }),
    },
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      update: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(0),
    },
    partnerProfile: { findUnique: jest.fn().mockResolvedValue(NEW_PARTNER) },
    service: {
      findUnique: jest.fn().mockResolvedValue({ slug: 'ac', isCustom: false }),
    },
    orderReassignment: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'r1' }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    orderOffer: {
      upsert: jest.fn(),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
    },
    orderStatusRequest: { updateMany: jest.fn() },
    orderTimeExtension: { updateMany: jest.fn() },
    orderStatusLog: { create: jest.fn() },
    user: {
      findUnique: jest.fn().mockResolvedValue({ id: 'admin', name: 'Admin A' }),
    },
    chatSession: {
      // The order's chat is the client's own row for the main service: the one with no direct partner on it
      // (chat/category-chat.ts), so it is looked up by findFirst, not by the old two-column unique key.
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'chat', partnerId: 'old-user' }),
      update: jest.fn(),
    },
    chatParticipant: { updateMany: jest.fn() },
  };
  const prisma = {
    ...tx,
    $transaction: jest
      .fn()
      .mockImplementation((work: (client: typeof tx) => unknown) => work(tx)),
  };
  const dispatch = {
    closeOffersAfterAcceptance: jest.fn(),
    assertLiveOffer: jest.fn().mockResolvedValue('offer'),
  };
  const events = { publishToUser: jest.fn() };
  const service = new OrderReassignmentService(
    prisma as never,
    dispatch as never,
    events,
  );
  return { service, tx, dispatch, events };
}

describe('when a running order may change partner', () => {
  it('only while running and before anyone arrived', () => {
    expect(
      reassignBlock({
        orderStatus: 'IN_PROGRESS',
        arrivedAt: null,
        completedAt: null,
      } as never),
    ).toBeNull();
    expect(
      reassignBlock({
        orderStatus: 'IN_PROGRESS',
        arrivedAt: new Date(),
        completedAt: null,
      } as never),
    ).toMatch(/arrived/);
    expect(
      reassignBlock({
        orderStatus: 'COMPLETED',
        arrivedAt: null,
        completedAt: new Date(),
      } as never),
    ).not.toBeNull();
    expect(
      reassignBlock({
        orderStatus: 'PENDING',
        arrivedAt: null,
        completedAt: null,
      } as never),
    ).not.toBeNull();
  });
});

describe('assigning directly', () => {
  it('moves the order, removes the old partner and specialist, and starts the new clock', async () => {
    const { service, tx, dispatch, events } = build();
    await service.reassign(
      admin,
      'o1',
      'new',
      'ASSIGN',
      'partner 3 hours late',
    );
    expect(tx.order.update.mock.calls[0][0].data).toMatchObject({
      partnerId: 'new',
      specialistId: null,
      arrivalShiftMin: 0,
      isOnHold: false,
    });
    expect(tx.order.update.mock.calls[0][0].data.acceptedAt).toBeInstanceOf(
      Date,
    );
    expect(dispatch.closeOffersAfterAcceptance).toHaveBeenCalledWith(
      tx,
      'o1',
      'new',
    );
    expect(tx.orderReassignment.update.mock.calls[0][0].data).toMatchObject({
      state: 'DONE',
    });
    // Waiting asks of the old partner close; the history says who and why.
    expect(
      tx.orderStatusRequest.updateMany.mock.calls[0][0].data,
    ).toMatchObject({ state: 'REJECTED' });
    expect(tx.orderStatusLog.create.mock.calls[0][0].data.reason).toContain(
      'Old Shop → New Shop',
    );
    // Out of the chat, and told.
    expect(tx.chatParticipant.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'old-user' }),
      }),
    );
    expect(tx.chatParticipant.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'tech-user' }),
      }),
    );
    expect(tx.chatSession.update).toHaveBeenCalledWith({
      where: { id: 'chat' },
      data: { partnerId: 'new-user' },
    });
    expect(events.publishToUser).toHaveBeenCalledWith(
      'new-user',
      'orderAssigned',
      expect.anything(),
    );
    expect(events.publishToUser).toHaveBeenCalledWith(
      'old-user',
      'orderRemoved',
      expect.anything(),
    );
  });

  it('keeps the old partner in the chat while they run another order of this client there', async () => {
    const { service, tx } = build();
    tx.order.count.mockResolvedValue(1);
    await service.reassign(admin, 'o1', 'new', 'ASSIGN', 'partner late');
    expect(tx.chatParticipant.updateMany).not.toHaveBeenCalled();
  });

  it('is refused once the partner arrived, and needs a reason', async () => {
    await expect(
      build({ ...ORDER, arrivedAt: new Date() }).service.reassign(
        admin,
        'o1',
        'new',
        'ASSIGN',
        'late',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      build().service.reassign(admin, 'o1', 'new', 'ASSIGN', ' '),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses the same partner, and one who may not get orders', async () => {
    await expect(
      build().service.reassign(admin, 'o1', 'old', 'ASSIGN', 'late'),
    ).rejects.toBeInstanceOf(BadRequestException);
    const { service, tx } = build();
    tx.partnerProfile.findUnique.mockResolvedValue({
      ...NEW_PARTNER,
      isAvailable: false,
    });
    await expect(
      service.reassign(admin, 'o1', 'new', 'ASSIGN', 'late'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('offering', () => {
  it('leaves the order with the old partner until the new one accepts', async () => {
    const { service, tx, events } = build();
    await service.reassign(admin, 'o1', 'new', 'OFFER', 'partner late');
    expect(tx.orderOffer.upsert).toHaveBeenCalled();
    expect(tx.order.update).not.toHaveBeenCalled();
    expect(events.publishToUser).toHaveBeenCalledWith(
      'new-user',
      'orderOffer',
      expect.anything(),
    );
  });

  it('moves the order when the new partner accepts', async () => {
    const { service, tx } = build();
    tx.partnerProfile.findUnique.mockResolvedValue({
      id: 'new',
      walletBalance: 0,
      companyName: 'New Shop',
      user: { name: 'New', username: 'new' },
    });
    tx.orderReassignment.findFirst.mockResolvedValue({
      id: 'r1',
      fromPartnerId: 'old',
      actorId: 'admin',
      reason: 'late',
    });
    await service.acceptOffer('o1', {
      id: 'new-user',
      role: 'PARTNER',
    } as never);
    expect(tx.order.update.mock.calls[0][0].data).toMatchObject({
      partnerId: 'new',
    });
  });

  it('ends without a change if the old partner arrived meanwhile', async () => {
    const { service, tx } = build({ ...ORDER, arrivedAt: new Date() });
    tx.partnerProfile.findUnique.mockResolvedValue({
      id: 'new',
      walletBalance: 0,
      companyName: null,
      user: { name: 'New', username: 'new' },
    });
    tx.orderReassignment.findFirst.mockResolvedValue({
      id: 'r1',
      fromPartnerId: 'old',
      actorId: 'admin',
      reason: 'late',
    });
    await expect(
      service.acceptOffer('o1', { id: 'new-user', role: 'PARTNER' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.order.update).not.toHaveBeenCalled();
  });
});

describe("the old partner's punctuality", () => {
  it('counts an order taken away while late as a late arrival', () => {
    expect(
      punctualityStats([], new Date(), [
        { arrivalLateMin: 180, noShowConfirmed: false },
      ]),
    ).toMatchObject({
      arrivalsCounted: 1,
      onTimeArrivals: 0,
      avgLateMin: 180,
      score: 0,
    });
  });

  it('does not count one taken away before they were late', () => {
    expect(
      punctualityStats([], new Date(), [
        { arrivalLateMin: 0, noShowConfirmed: false },
      ]).score,
    ).toBeNull();
  });
});
