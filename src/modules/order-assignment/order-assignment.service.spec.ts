import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { OrderAssignmentService } from './order-assignment.service';

const order = {
  referenceCode: 'ABC123',
  orderStatus: 'PENDING',
  isOnHold: false,
  serviceId: 's1',
  service: { name: 'AC Repair' },
  client: { userId: 'client-user' },
  bookingDetail: { districtId: 1, upazilaId: 10 },
};

const goodPartner = {
  id: 'p1',
  isAvailable: true,
  isBlockedForNegative: false,
  walletBalance: 0,
  isCompanyEmployee: false,
  dueLimit: null,
  user: {
    id: 'partner-user',
    status: 'ACTIVE',
    isRestricted: false,
    serviceAssignments: [{ id: 'sa1' }],
  },
};

function build(
  options: { order?: Partial<typeof order> | null; partner?: unknown } = {},
) {
  const tx = {
    $queryRaw: jest.fn(),
    platformSetting: {
      findUnique: jest.fn().mockResolvedValue({ partnerDueLimit: 2400 }),
    },
    order: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.order === null ? null : { ...order, ...options.order },
        ),
      update: jest.fn(),
    },
    partnerProfile: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.partner === undefined ? goodPartner : options.partner,
        ),
    },
    orderOffer: {
      updateMany: jest.fn(),
      aggregate: jest.fn().mockResolvedValue({ _max: { wave: 2 } }),
      upsert: jest.fn(),
    },
    activityLog: { create: jest.fn(), createMany: jest.fn() },
    orderBookingDetail: { updateMany: jest.fn() },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const dispatch = {
    closeOffersAfterAcceptance: jest.fn(),
    dispatchNextWave: jest.fn().mockResolvedValue(5),
  };
  const events = { publishToUser: jest.fn() };
  return {
    service: new OrderAssignmentService(
      prisma as never,
      dispatch as never,
      events,
    ),
    tx,
    prisma,
    dispatch,
    events,
  };
}

const admin = { id: 'admin-1' };

describe('OrderAssignmentService.assign', () => {
  const tomorrow = () =>
    new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

  it("an Unassigned (held) order needs the visit's day and time, which replace its stand-in day", async () => {
    const held = build({ order: { isOnHold: true } });
    await expect(
      held.service.assign(admin, 'o1', 'p1', 'ASSIGN'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(held.tx.order.update).not.toHaveBeenCalled();

    const { service, tx } = build({ order: { isOnHold: true } });
    const day = tomorrow();
    await service.assign(admin, 'o1', 'p1', 'ASSIGN', {
      scheduledDate: day,
      timeSlot: '11:00 AM - 01:00 PM',
    });
    expect(tx.orderBookingDetail.updateMany).toHaveBeenCalledWith({
      where: { orderId: 'o1' },
      data: {
        scheduledDate: new Date(`${day}T00:00:00.000Z`),
        timeSlot: '11:00 AM - 01:00 PM',
      },
    });
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: expect.objectContaining({ isOnHold: false, followUpAt: null }),
    });
  });

  it('an unserved Hold order keeps the visit the client chose', async () => {
    const { service, tx } = build({
      order: { isOnHold: true, unservedAt: new Date() } as never,
    });
    await service.assign(admin, 'o1', 'p1', 'ASSIGN');
    expect(tx.orderBookingDetail.updateMany).not.toHaveBeenCalled();
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: expect.objectContaining({
        isOnHold: false,
        orderStatus: 'IN_PROGRESS',
      }),
    });
  });

  it('refuses half a visit (a day with no slot)', async () => {
    const { service } = build();
    await expect(
      service.assign(admin, 'o1', 'p1', 'OFFER', { scheduledDate: tomorrow() }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("OFFER: no partner is chosen; the system's waves start afresh (5 at a time) and tell the partners themselves", async () => {
    const { service, tx, dispatch, events } = build();
    expect(await service.assign(admin, 'o1', undefined, 'OFFER')).toEqual({
      orderId: 'o1',
      partnerId: null,
      mode: 'OFFER',
      offeredCount: 5,
    });
    expect(dispatch.dispatchNextWave).toHaveBeenCalledWith(
      'o1',
      undefined,
      undefined,
      { freshRoundBy: 'admin-1' },
    );
    expect(tx.partnerProfile.findUnique).not.toHaveBeenCalled();
    expect(tx.order.update).not.toHaveBeenCalled();
    expect(events.publishToUser).not.toHaveBeenCalled();
  });

  it('OFFER: says so when nobody can be offered the order (Assign directly is left)', async () => {
    const { service, dispatch } = build();
    dispatch.dispatchNextWave.mockResolvedValue(0);
    await expect(
      service.assign(admin, 'o1', undefined, 'OFFER'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('ASSIGN needs a partner', async () => {
    const { service, tx } = build();
    await expect(
      service.assign(admin, 'o1', undefined, 'ASSIGN'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('ASSIGN: the order becomes theirs and the work starts, and the other offers are closed', async () => {
    const { service, tx, dispatch, events } = build();
    await service.assign(admin, 'o1', 'p1', 'ASSIGN');
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: expect.objectContaining({
        partnerId: 'p1',
        orderStatus: 'IN_PROGRESS',
        acceptedAt: expect.any(Date),
      }),
    });
    expect(dispatch.closeOffersAfterAcceptance).toHaveBeenCalledWith(
      tx,
      'o1',
      'p1',
    );
    expect(events.publishToUser).toHaveBeenCalledWith(
      'partner-user',
      'orderAssigned',
      expect.any(Object),
    );
  });

  it('only works while nobody has taken the order', async () => {
    const { service, tx, events } = build({
      order: { orderStatus: 'ACCEPTED' },
    });
    await expect(
      service.assign(admin, 'o1', 'p1', 'ASSIGN'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.order.update).not.toHaveBeenCalled();
    expect(events.publishToUser).not.toHaveBeenCalled();
  });

  it('turns away a partner who dispatch would never ask', async () => {
    const cases: Array<[string, unknown]> = [
      [
        'blocked',
        {
          ...goodPartner,
          user: { ...goodPartner.user, status: 'SUSPENDED' },
        },
      ],
      [
        'restricted',
        { ...goodPartner, user: { ...goodPartner.user, isRestricted: true } },
      ],
      [
        'a due at the limit',
        { ...goodPartner, isBlockedForNegative: true, walletBalance: -2400 },
      ],
      ['unavailable', { ...goodPartner, isAvailable: false }],
      [
        'no skill',
        {
          ...goodPartner,
          user: { ...goodPartner.user, serviceAssignments: [] },
        },
      ],
      [
        'the client',
        {
          ...goodPartner,
          user: { ...goodPartner.user, id: 'client-user' },
        },
      ],
    ];
    for (const [, partner] of cases) {
      const { service, tx } = build({ partner });
      await expect(
        service.assign(admin, 'o1', 'p1', 'ASSIGN'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(tx.order.update).not.toHaveBeenCalled();
    }
  });

  it('still gives the order to a partner whose due is under their limit', async () => {
    const { service, tx } = build({
      partner: {
        ...goodPartner,
        isBlockedForNegative: true,
        isAvailable: false,
        walletBalance: -2399,
      },
    });
    await service.assign(admin, 'o1', 'p1', 'ASSIGN');
    expect(tx.order.update).toHaveBeenCalled();
  });

  it('never stops a company employee, however much they owe', async () => {
    const { service, tx } = build({
      partner: {
        ...goodPartner,
        isBlockedForNegative: true,
        isAvailable: false,
        walletBalance: -90000,
        isCompanyEmployee: true,
      },
    });
    await service.assign(admin, 'o1', 'p1', 'ASSIGN');
    expect(tx.order.update).toHaveBeenCalled();
  });

  it('answers 404 for a missing order or partner', async () => {
    await expect(
      build({ order: null }).service.assign(admin, 'o1', 'p1', 'OFFER'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      build({ partner: null }).service.assign(admin, 'o1', 'p1', 'ASSIGN'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('does not undo the assignment when the notification fails', async () => {
    const { service, events } = build();
    events.publishToUser.mockImplementation(() => {
      throw new Error('socket down');
    });
    await expect(
      service.assign(admin, 'o1', 'p1', 'ASSIGN'),
    ).resolves.toMatchObject({ mode: 'ASSIGN' });
  });
});

describe('OrderAssignmentService.listAssignable', () => {
  it('puts partners who can take it and cover the place first, and says why the others cannot', async () => {
    const { service, prisma } = build();
    const row = (
      id: string,
      over: Record<string, unknown>,
      areas: Array<{ districtId: number; upazilaId: number }>,
    ) => ({
      ...goodPartner,
      id,
      companyName: id,
      rating: 4,
      user: { ...goodPartner.user, id: `u-${id}`, ...(over.user as object) },
      isAvailable: over.isAvailable ?? true,
      serviceAreas: areas,
      orderOffers: [],
    });
    (
      prisma as unknown as { partnerProfile: { findMany: jest.Mock } }
    ).partnerProfile.findMany = jest
      .fn()
      .mockResolvedValue([
        row('far', {}, [{ districtId: 2, upazilaId: 99 }]),
        row('blocked', { user: { status: 'BANNED' } }, [
          { districtId: 1, upazilaId: 10 },
        ]),
        row('near', {}, [{ districtId: 1, upazilaId: 10 }]),
        row('district', {}, [{ districtId: 1, upazilaId: 11 }]),
      ]);
    (
      prisma as unknown as { order: { findUnique: jest.Mock } }
    ).order.findUnique = jest.fn().mockResolvedValue(order);
    const rows = await service.listAssignable('o1');
    expect(rows.map((r) => r.id)).toEqual([
      'near',
      'district',
      'far',
      'blocked',
    ]);
    expect(rows.find((r) => r.id === 'blocked')).toMatchObject({
      canAssign: false,
      blockedReason: 'Banned',
    });
    expect(rows.find((r) => r.id === 'near')).toMatchObject({
      canAssign: true,
      coversUpazila: true,
    });
    expect(rows.find((r) => r.id === 'district')).toMatchObject({
      coversUpazila: false,
      coversDistrict: true,
    });
  });

  it('asks only for partners of the order\'s own kind (docs/digital-service.md)', async () => {
    const { service, prisma } = build();
    const findMany = jest.fn().mockResolvedValue([]);
    (
      prisma as unknown as { partnerProfile: { findMany: jest.Mock } }
    ).partnerProfile.findMany = findMany;
    (
      prisma as unknown as { order: { findUnique: jest.Mock } }
    ).order.findUnique = jest
      .fn()
      .mockResolvedValue({ ...order, serviceKind: 'DIGITAL' });

    await service.listAssignable('o1');
    const where = findMany.mock.calls[0][0].where as {
      kind: string;
      OR: Array<Record<string, unknown>>;
    };
    expect(where.kind).toBe('DIGITAL');
    // On a digital order an approved partner still sitting on their client side is listed too.
    expect(where.OR).toEqual([
      { user: { role: 'PARTNER' } },
      { user: { role: 'CLIENT' }, kyc: { status: 'APPROVED' } },
    ]);
  });

  it('a Home & Field order still asks only for accounts on the partner side', async () => {
    const { service, prisma } = build();
    const findMany = jest.fn().mockResolvedValue([]);
    (
      prisma as unknown as { partnerProfile: { findMany: jest.Mock } }
    ).partnerProfile.findMany = findMany;
    (
      prisma as unknown as { order: { findUnique: jest.Mock } }
    ).order.findUnique = jest
      .fn()
      .mockResolvedValue({ ...order, serviceKind: 'HOME' });

    await service.listAssignable('o1');
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      kind: 'HOME',
      user: { role: 'PARTNER' },
    });
  });

  it('counts a digital partner as covering the place: they work everywhere', async () => {
    const { service, prisma } = build();
    (
      prisma as unknown as { partnerProfile: { findMany: jest.Mock } }
    ).partnerProfile.findMany = jest.fn().mockResolvedValue([
      {
        ...goodPartner,
        id: 'digital',
        companyName: 'digital',
        rating: 4,
        user: { ...goodPartner.user, id: 'u-digital' },
        isAvailable: true,
        // No work area at all, as a digital partner has none.
        serviceAreas: [],
        orderOffers: [],
      },
    ]);
    (
      prisma as unknown as { order: { findUnique: jest.Mock } }
    ).order.findUnique = jest
      .fn()
      .mockResolvedValue({ ...order, serviceKind: 'DIGITAL' });

    const rows = await service.listAssignable('o1');
    expect(rows[0]).toMatchObject({
      id: 'digital',
      canAssign: true,
      coversUpazila: true,
      coversDistrict: true,
    });
  });
});

describe('OrderAssignmentService.setFollowUp', () => {
  it("moves a held order's follow-up, and refuses any other order", async () => {
    const { service, prisma } = build();
    const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    Object.assign(prisma.order, {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    });
    const result = await service.setFollowUp('o1', day, '09:00 AM - 11:00 AM');
    expect(result.followUpAt).toEqual(new Date(`${day}T03:00:00.000Z`));
    expect(
      (prisma.order as unknown as { updateMany: jest.Mock }).updateMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'o1', orderStatus: 'PENDING', isOnHold: true },
      }),
    );

    (
      prisma.order as unknown as { updateMany: jest.Mock }
    ).updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.setFollowUp('o1', day, '09:00 AM - 11:00 AM'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
