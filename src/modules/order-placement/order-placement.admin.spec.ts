import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AdminPlaceOrderDto } from './dto/place-order.dto';
import { OrderPlacementService } from './order-placement.service';
import { assertNotOfficeStaff } from './office-staff';
import { resetCustomServiceCache } from './custom-service';

const adminOrigin = { createdByRole: 'ADMIN', createdById: 'admin-1' } as const;
const dto = {
  clientPhone: '+8801712345678',
  clientName: ' Rafi ',
  serviceId: 's1',
  districtId: 1,
  upazilaId: 1,
  addressDetail: 'x',
  scheduledDate: '2030-01-01',
  timeSlot: '10:00',
} as AdminPlaceOrderDto;

function build(existing: { id: string; role: string; status: string } | null) {
  const prisma = {
    user: {
      findFirst: jest.fn().mockResolvedValue(existing),
      create: jest.fn().mockResolvedValue({
        id: 'new-user',
        role: 'CLIENT',
        status: 'ACTIVE',
      }),
    },
  };
  const service = new OrderPlacementService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const placeOrder = jest
    .spyOn(service, 'placeOrder')
    .mockResolvedValue({ order: {} } as never);
  return { service, prisma, placeOrder };
}

describe('OrderPlacementService.placeOrderForClient', () => {
  it('creates a client account for a new number and orders as that client', async () => {
    const { service, prisma, placeOrder } = build(null);
    await service.placeOrderForClient(dto, adminOrigin);
    expect(prisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          mobileNumber: '+8801712345678',
          name: 'Rafi',
          role: 'CLIENT',
        }),
      }),
    );
    expect(placeOrder).toHaveBeenCalledWith(
      expect.not.objectContaining({ clientPhone: expect.anything() }),
      { id: 'new-user', role: 'CLIENT' },
      adminOrigin,
    );
  });

  it('reuses an existing client', async () => {
    const { service, prisma, placeOrder } = build({
      id: 'c1',
      role: 'CLIENT',
      status: 'ACTIVE',
    });
    await service.placeOrderForClient(dto, adminOrigin);
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(placeOrder).toHaveBeenCalledWith(
      expect.anything(),
      { id: 'c1', role: 'CLIENT' },
      adminOrigin,
    );
  });

  it('refuses a number that belongs to a partner or other role', async () => {
    const { service, placeOrder } = build({
      id: 'p1',
      role: 'PARTNER',
      status: 'ACTIVE',
    });
    await expect(
      service.placeOrderForClient(dto, adminOrigin),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('refuses a blocked or banned client', async () => {
    const { service, placeOrder } = build({
      id: 'c1',
      role: 'CLIENT',
      status: 'SUSPENDED',
    });
    await expect(
      service.placeOrderForClient(dto, adminOrigin),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(placeOrder).not.toHaveBeenCalled();
  });
});

describe('OrderPlacementService.lookupClient (admin New order form)', () => {
  function buildLookup(
    user: unknown,
    saved: unknown = null,
    lastOrder: unknown = null,
  ) {
    const prisma = {
      user: { findFirst: jest.fn().mockResolvedValue(user) },
      userAddress: { findFirst: jest.fn().mockResolvedValue(saved) },
      orderBookingDetail: { findFirst: jest.fn().mockResolvedValue(lastOrder) },
    };
    return {
      service: new OrderPlacementService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
      ),
      prisma,
    };
  }
  const client = {
    id: 'c1',
    name: 'Rafi',
    role: 'CLIENT',
    status: 'ACTIVE',
    districtId: 1,
    upazilaId: 9,
  };

  it('says a new number is not found', async () => {
    const { service } = buildLookup(null);
    await expect(service.lookupClient('+8801712345678')).resolves.toEqual({
      found: false,
    });
  });

  it("finds the number however it was stored and returns the client's name and saved place", async () => {
    const { service, prisma } = buildLookup(client, {
      addressText: 'House 1, Road 2',
    });
    const result = await service.lookupClient('+8801712345678');
    expect(prisma.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          mobileNumber: {
            in: ['+8801712345678', '8801712345678', '01712345678'],
          },
        },
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        found: true,
        name: 'Rafi',
        districtId: 1,
        upazilaId: 9,
        addressDetail: 'House 1, Road 2',
      }),
    );
  });

  it('falls back to the latest order when nothing is saved on the profile', async () => {
    const { service } = buildLookup(
      { ...client, districtId: null, upazilaId: null },
      null,
      { districtId: 3, upazilaId: 30, addressDetail: 'Old place' },
    );
    await expect(service.lookupClient('+8801712345678')).resolves.toEqual(
      expect.objectContaining({
        districtId: 3,
        upazilaId: 30,
        addressDetail: 'Old place',
      }),
    );
  });

  it('gives no address for a number that is not a client', async () => {
    const { service, prisma } = buildLookup({ ...client, role: 'PARTNER' });
    await expect(service.lookupClient('+8801712345678')).resolves.toEqual(
      expect.objectContaining({
        found: true,
        role: 'PARTNER',
        addressDetail: null,
      }),
    );
    expect(prisma.userAddress.findFirst).not.toHaveBeenCalled();
  });
});

describe('OrderPlacementService.placeCustomOrderForClient (a service not in the catalog)', () => {
  const customDto = {
    clientPhone: '+8801712345678',
    mainServiceName: ' Generator ',
    subServiceName: ' Generator servicing ',
    description: 'Makes a noise',
    price: 2500,
    districtId: 1,
    upazilaId: 9,
    addressDetail: ' House 1 ',
    // Tomorrow: bookings open only 30 days ahead.
    scheduledDate: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
    timeSlot: '09:00 AM - 11:00 AM',
  };

  function buildCustom() {
    resetCustomServiceCache();
    const prisma = {
      user: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'c1', role: 'CLIENT', status: 'ACTIVE' }),
      },
      serviceCategory: {
        upsert: jest.fn().mockResolvedValue({ id: 'custom-cat' }),
        findFirst: jest.fn().mockResolvedValue({ id: 'ac' }),
      },
      service: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'custom-svc' }),
      },
      orderItem: { create: jest.fn().mockReturnValue('item') },
      orderBookingDetail: { create: jest.fn().mockReturnValue('detail') },
      order: { delete: jest.fn() },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    const orders = { create: jest.fn().mockResolvedValue({ id: 'o1' }) };
    const locations = { isValidLocation: jest.fn().mockReturnValue(true) };
    const service = new OrderPlacementService(
      prisma as never,
      orders as never,
      locations as never,
      {} as never,
    );
    // Saving the place to the profile is covered elsewhere.
    jest
      .spyOn(
        service as unknown as { rememberAddress: () => Promise<void> },
        'rememberAddress',
      )
      .mockResolvedValue();
    return { service, prisma, orders };
  }

  it('prices the order at what the admin typed, on the hidden custom service, with the typed names kept', async () => {
    const { service, prisma, orders } = buildCustom();
    const result = await service.placeCustomOrderForClient(
      customDto,
      adminOrigin,
    );

    expect(prisma.service.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isActive: false }),
      }),
    );
    expect(orders.create).toHaveBeenCalledWith(
      { serviceId: 'custom-svc', originalPrice: 2500 },
      { id: 'c1', role: 'CLIENT' },
      { districtId: 1, upazilaId: 9 },
      { origin: adminOrigin },
    );
    expect(prisma.orderBookingDetail.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        customServiceName: 'Generator',
        subServiceName: 'Generator servicing',
        description: 'Makes a noise',
        addressDetail: 'House 1',
      }),
    });
    expect(result.quote).toEqual({
      lines: [
        {
          label: 'Generator servicing',
          unitPrice: 2500,
          count: 1,
          amount: 2500,
        },
      ],
      total: 2500,
    });
  });

  it('without a price, waits for the price the partner sends after the visit', async () => {
    const { service, prisma, orders } = buildCustom();
    const { price: _price, ...noPrice } = customDto;
    const result = await service.placeCustomOrderForClient(
      { ...noPrice, durationMin: 180 },
      adminOrigin,
    );

    expect(orders.create).toHaveBeenCalledWith(
      { serviceId: 'custom-svc', originalPrice: 0 },
      { id: 'c1', role: 'CLIENT' },
      { districtId: 1, upazilaId: 9 },
      { origin: adminOrigin, isPricePending: true },
    );
    // The work time staff gave (3 hours) is kept on the order line.
    expect(prisma.orderItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        unitPriceSnapshot: 0,
        lineTotal: 0,
        durationSnapshot: 180,
      }),
    });
    expect(prisma.orderBookingDetail.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ priceBreakdown: [] }),
    });
    expect(result.quote).toEqual({ lines: [], total: 0 });
  });

  it("with a main service (the Services tab's Custom card), is that service's custom request, like a client's own", async () => {
    const { service, prisma, orders } = buildCustom();
    prisma.service.findFirst.mockResolvedValue({ id: 'ac-custom' });
    const { price: _price, ...noPrice } = customDto;
    await service.placeCustomOrderForClient(
      { ...noPrice, categoryId: 'ac' },
      adminOrigin,
    );

    expect(prisma.serviceCategory.upsert).not.toHaveBeenCalled();
    expect(orders.create).toHaveBeenCalledWith(
      { serviceId: 'ac-custom', originalPrice: 0 },
      { id: 'c1', role: 'CLIENT' },
      { districtId: 1, upazilaId: 9 },
      { origin: adminOrigin, serviceIds: ['ac-custom'], isPricePending: true },
    );
  });

  it("staff's Unassigned order on Hold: passes the hold and its follow-up time on; the follow-up stands in as the booking day", async () => {
    const { service, orders, prisma } = buildCustom();
    const {
      price: _price,
      scheduledDate: _d,
      timeSlot: _t,
      ...noPrice
    } = customDto;
    const followUpDate = customDto.scheduledDate;
    await service.placeCustomOrderForClient(
      {
        ...noPrice,
        scheduledDate: '',
        timeSlot: '',
        unassignedStatus: 'HOLD',
        unassignedReason: ' Partner later ',
        followUpDate,
        followUpSlot: '09:00 AM - 11:00 AM',
      },
      adminOrigin,
    );
    const options = orders.create.mock.calls[0][3];
    expect(options.unassigned).toEqual({
      status: 'HOLD',
      reason: 'Partner later',
      followUpAt: new Date(`${followUpDate}T03:00:00.000Z`),
    });
    expect(prisma.orderBookingDetail.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        scheduledDate: new Date(`${followUpDate}T00:00:00.000Z`),
        timeSlot: '09:00 AM - 11:00 AM',
      }),
    });
  });

  it('a held one needs its follow-up time', async () => {
    const { service, orders } = buildCustom();
    await expect(
      service.placeCustomOrderForClient(
        { ...customDto, unassignedStatus: 'HOLD' },
        adminOrigin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(orders.create).not.toHaveBeenCalled();
  });

  it('a cancelled one needs a reason, and its history says who cancelled it', async () => {
    const { service, orders, prisma } = buildCustom();
    await expect(
      service.placeCustomOrderForClient(
        { ...customDto, unassignedStatus: 'CANCELLED' },
        adminOrigin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(orders.create).not.toHaveBeenCalled();

    Object.assign(prisma.user, {
      findUnique: jest
        .fn()
        .mockResolvedValue({ role: 'COUNSELOR', name: 'Rahim' }),
    });
    Object.assign(prisma, { orderStatusLog: { create: jest.fn() } });
    await service.placeCustomOrderForClient(
      {
        ...customDto,
        unassignedStatus: 'CANCELLED',
        unassignedReason: 'price too high',
      },
      adminOrigin,
    );
    expect(orders.create.mock.calls[0][3].unassigned).toEqual({
      status: 'CANCELLED',
      reason: 'price too high',
      followUpAt: undefined,
    });
    expect(
      (prisma as unknown as { orderStatusLog: { create: jest.Mock } })
        .orderStatusLog.create,
    ).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: 'o1',
        fromStatus: 'PENDING',
        toStatus: 'CANCELLED',
        changedByRole: 'COUNSELOR',
        reason: 'price too high',
      }),
    });
  });

  it("refuses an Unassigned order on a partner's own order", async () => {
    const { service, orders } = buildCustom();
    await expect(
      service.placeCustomOrderForClient(
        {
          ...customDto,
          unassignedStatus: 'CANCELLED',
          unassignedReason: 'later',
        },
        {
          createdByRole: 'PARTNER',
          createdById: 'u-p',
          ownPartnerId: 'p1',
        } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(orders.create).not.toHaveBeenCalled();
  });

  it('refuses a main service that is gone or hidden', async () => {
    const { service, prisma, orders } = buildCustom();
    prisma.serviceCategory.findFirst.mockResolvedValue(null);
    await expect(
      service.placeCustomOrderForClient(
        { ...customDto, categoryId: 'gone' },
        adminOrigin,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(orders.create).not.toHaveBeenCalled();
  });

  it('refuses a phone number in the typed names (partners read them)', async () => {
    const { service, orders } = buildCustom();
    await expect(
      service.placeCustomOrderForClient(
        { ...customDto, subServiceName: 'Call 01712345678' },
        adminOrigin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(orders.create).not.toHaveBeenCalled();
  });
});

describe('OrderPlacementService.originFor (who is booking for a client)', () => {
  function buildOrigin(
    partner: {
      id: string;
      kycGraceUntil?: Date | null;
      kyc?: { status: string } | null;
    } | null,
  ) {
    const prisma = {
      partnerProfile: { findUnique: jest.fn().mockResolvedValue(partner) },
    };
    return new OrderPlacementService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );
  }

  it('tags a staff booking as ADMIN, dispatched as usual', async () => {
    await expect(
      buildOrigin(null).originFor({ id: 'a1', role: 'MANAGER' }),
    ).resolves.toEqual({ createdByRole: 'ADMIN', createdById: 'a1' });
  });

  it("tags a verified partner's booking as PARTNER and keeps it for that partner", async () => {
    const verified = {
      id: 'pp1',
      kycGraceUntil: null,
      kyc: { status: 'APPROVED' },
    };
    await expect(
      buildOrigin(verified).originFor({ id: 'u1', role: 'PARTNER' }),
    ).resolves.toEqual({
      createdByRole: 'PARTNER',
      createdById: 'u1',
      ownPartnerId: 'pp1',
    });
  });

  it('lets a partner from before KYC book while their grace period lasts', async () => {
    const inGrace = {
      id: 'pp1',
      kycGraceUntil: new Date(Date.now() + 86_400_000),
      kyc: null,
    };
    await expect(
      buildOrigin(inGrace).originFor({ id: 'u1', role: 'PARTNER' }),
    ).resolves.toMatchObject({ ownPartnerId: 'pp1' });
  });

  it('refuses a partner who is not verified and has no grace', async () => {
    await expect(
      buildOrigin({
        id: 'pp1',
        kycGraceUntil: null,
        kyc: { status: 'PENDING' },
      }).originFor({ id: 'u1', role: 'PARTNER' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      buildOrigin({
        id: 'pp1',
        kycGraceUntil: new Date(0),
        kyc: null,
      }).originFor({ id: 'u1', role: 'PARTNER' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a partner account with no partner profile', async () => {
    await expect(
      buildOrigin(null).originFor({ id: 'u1', role: 'PARTNER' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('OrderPlacementService.originFor (a specialist booking for their partner)', () => {
  function buildSpecialistOrigin(
    specialist: {
      id: string;
      partnerAgency: {
        id: string;
        kycGraceUntil?: Date | null;
        kyc?: { status: string } | null;
      } | null;
    } | null,
  ) {
    const prisma = {
      specialistProfile: {
        findUnique: jest.fn().mockResolvedValue(specialist),
      },
    };
    return new OrderPlacementService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );
  }

  it("gives the order to the specialist's partner, with the specialist on it", async () => {
    const specialist = {
      id: 'tp1',
      partnerAgency: {
        id: 'pp1',
        kycGraceUntil: null,
        kyc: { status: 'APPROVED' },
      },
    };
    await expect(
      buildSpecialistOrigin(specialist).originFor({
        id: 't1',
        role: 'SPECIALIST',
      }),
    ).resolves.toEqual({
      createdByRole: 'PARTNER',
      createdById: 't1',
      ownPartnerId: 'pp1',
      specialistId: 'tp1',
    });
  });

  it('refuses a specialist who is not in any partner team', async () => {
    await expect(
      buildSpecialistOrigin({ id: 'tp1', partnerAgency: null }).originFor({
        id: 't1',
        role: 'SPECIALIST',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      buildSpecialistOrigin(null).originFor({ id: 't1', role: 'SPECIALIST' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses while their partner is not verified and has no grace', async () => {
    const specialist = {
      id: 'tp1',
      partnerAgency: {
        id: 'pp1',
        kycGraceUntil: null,
        kyc: { status: 'PENDING' },
      },
    };
    await expect(
      buildSpecialistOrigin(specialist).originFor({
        id: 't1',
        role: 'SPECIALIST',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('assertNotOfficeStaff: office staff never own an order (they book for a client by phone)', () => {
  it.each(['ADMIN', 'MANAGER', 'SUPPORT', 'HR', 'COUNSELOR'])(
    "refuses %s on the client's own routes",
    (role) => {
      expect(() => assertNotOfficeStaff({ role })).toThrow(ForbiddenException);
    },
  );

  it.each(['CLIENT', 'PARTNER', 'SPECIALIST'])(
    'lets %s through as before',
    (role) => {
      expect(() => assertNotOfficeStaff({ role })).not.toThrow();
    },
  );
});
