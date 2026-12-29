import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AdminMembersService } from './admin-members.service';

function build(
  member: {
    role?: string;
    status?: string;
    isRestricted?: boolean;
    partnerProfile?: { id: string; partnerStatus: string } | null;
  } | null = {},
) {
  const tx = {
    user: { update: jest.fn() },
    activityLog: { create: jest.fn() },
    refreshToken: { updateMany: jest.fn() },
    orderOffer: { updateMany: jest.fn() },
    partnerProfile: { update: jest.fn() },
    clientProfile: { upsert: jest.fn() },
  };
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(
        member && {
          id: 'm1',
          role: 'PARTNER',
          status: 'ACTIVE',
          isRestricted: false,
          ...member,
        },
      ),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const service = new AdminMembersService(
    prisma as never,
    { getDistricts: () => [], getUpazilas: () => [] } as never,
    {} as never,
    {} as never,
  );
  // The real details are covered by the screen; here only the rules around changing a member matter.
  jest.spyOn(service, 'getDetails').mockResolvedValue({} as never);
  return { service, tx, prisma };
}

const admin = { id: 'admin-1', role: 'ADMIN' };
const manager = { id: 'manager-1', role: 'MANAGER' };

describe('AdminMembersService.moderate', () => {
  it('never lets staff moderate themselves', async () => {
    const { service } = build();
    await expect(
      service.moderate(admin, 'admin-1', 'BLOCK'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('never touches a staff account', async () => {
    const { service } = build({ role: 'ADMIN' });
    await expect(service.moderate(admin, 'm1', 'BAN')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('keeps banning for admins; a manager may still block', async () => {
    const { service } = build();
    await expect(service.moderate(manager, 'm1', 'BAN')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.moderate(manager, 'm1', 'BLOCK'),
    ).resolves.toBeDefined();
  });

  it('blocking signs the person out and withdraws the offers they still hold', async () => {
    const { service, tx } = build();
    await service.moderate(admin, 'm1', 'BLOCK', ' abuse ');
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'SUSPENDED' },
    });
    expect(tx.refreshToken.updateMany).toHaveBeenCalled();
    expect(tx.orderOffer.updateMany).toHaveBeenCalled();
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: {
        type: 'USER_MODERATION',
        userId: 'm1',
        actorId: 'admin-1',
        detail: 'BLOCK',
        reason: 'abuse',
      },
    });
  });

  it('restricting keeps the session but withdraws open offers', async () => {
    const { service, tx } = build();
    await service.moderate(admin, 'm1', 'RESTRICT');
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { isRestricted: true },
    });
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(tx.orderOffer.updateMany).toHaveBeenCalled();
  });

  it('lifting only works from the matching state', async () => {
    await expect(
      build({ status: 'ACTIVE' }).service.moderate(admin, 'm1', 'UNBLOCK'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build({ status: 'SUSPENDED' }).service.moderate(admin, 'm1', 'UNBAN'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build({ status: 'BANNED' }).service.moderate(admin, 'm1', 'BLOCK'),
    ).rejects.toBeInstanceOf(BadRequestException);
    const { service, tx } = build({ status: 'BANNED' });
    await service.moderate(admin, 'm1', 'UNBAN');
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'ACTIVE' },
    });
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
  });
});

describe('AdminMembersService.moderate on the partner side (owner, 2026-12-09)', () => {
  const profile = (partnerStatus = 'ACTIVE') => ({ id: 'pp1', partnerStatus });

  it('banning a partner closes only the partner side and leaves them a signed-in client', async () => {
    const { service, tx } = build({ partnerProfile: profile() });
    await service.moderate(admin, 'm1', 'BAN', 'fraud');
    expect(tx.partnerProfile.update).toHaveBeenCalledWith({
      where: { id: 'pp1' },
      data: { partnerStatus: 'BANNED' },
    });
    expect(tx.clientProfile.upsert).toHaveBeenCalled();
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { role: 'CLIENT' },
    });
    expect(tx.user.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: expect.anything() }),
      }),
    );
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(tx.orderOffer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { partnerId: 'pp1', status: 'OFFERED' },
      }),
    );
    expect(tx.activityLog.create).toHaveBeenCalledWith({
      data: {
        type: 'USER_MODERATION',
        userId: 'm1',
        actorId: 'admin-1',
        detail: 'PARTNER_BAN',
        reason: 'fraud',
      },
    });
  });

  it('blocking a partner is partner-side too, and still needs no admin', async () => {
    const { service, tx } = build({ partnerProfile: profile() });
    await service.moderate(manager, 'm1', 'BLOCK');
    expect(tx.partnerProfile.update).toHaveBeenCalledWith({
      where: { id: 'pp1' },
      data: { partnerStatus: 'SUSPENDED' },
    });
  });

  it('unbanning the client that remains reopens the partner side without changing the role', async () => {
    const { service, tx } = build({
      role: 'CLIENT',
      partnerProfile: profile('BANNED'),
    });
    await service.moderate(admin, 'm1', 'UNBAN');
    expect(tx.partnerProfile.update).toHaveBeenCalledWith({
      where: { id: 'pp1' },
      data: { partnerStatus: 'ACTIVE' },
    });
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('banning the client that remains bans the whole account, as before', async () => {
    const { service, tx } = build({
      role: 'CLIENT',
      partnerProfile: profile('BANNED'),
    });
    await service.moderate(admin, 'm1', 'BAN');
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'm1' },
      data: { status: 'BANNED' },
    });
    expect(tx.partnerProfile.update).not.toHaveBeenCalled();
  });

  it('a partner-side ban is not turned into a block', async () => {
    const { service } = build({
      role: 'CLIENT',
      partnerProfile: profile('BANNED'),
    });
    // A client block is account-wide (the client side), so it goes through the old path.
    await expect(service.moderate(admin, 'm1', 'BLOCK')).resolves.toBeDefined();
  });
});

describe('AdminMembersService.create', () => {
  function buildCreate(existing: { role: string } | null, validPair = true) {
    const tx = {
      user: {
        create: jest.fn().mockResolvedValue({ id: 'u-new', role: 'PARTNER' }),
      },
      clientProfile: { create: jest.fn() },
      partnerProfile: {
        create: jest.fn().mockResolvedValue({ id: 'pp-new' }),
      },
      partnerServiceArea: { create: jest.fn() },
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(existing) },
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
    };
    const locations = {
      isValidLocation: jest.fn().mockReturnValue(validPair),
      getDistricts: () => [],
      getUpazilas: () => [],
    };
    return {
      service: new AdminMembersService(
        prisma as never,
        locations as never,
        {} as never,
        {} as never,
      ),
      tx,
    };
  }
  const partner = {
    role: 'PARTNER' as const,
    mobileNumber: '+8801700000001',
    name: ' Ali ',
    companyName: 'Ali Care',
    districtId: 1,
    upazilaId: 10,
  };

  it('creates a partner with the profile and the upazila they take orders in', async () => {
    const { service, tx } = buildCreate(null);
    await service.create(partner);
    expect(tx.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          role: 'PARTNER',
          status: 'ACTIVE',
          isVerified: true,
          name: 'Ali',
        }),
      }),
    );
    expect(tx.partnerProfile.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { userId: 'u-new', companyName: 'Ali Care' },
      }),
    );
    expect(tx.partnerServiceArea.create).toHaveBeenCalledWith({
      data: { partnerId: 'pp-new', districtId: 1, upazilaId: 10 },
    });
  });

  it('creates a client with a client profile and no partner rows', async () => {
    const { service, tx } = buildCreate(null);
    await service.create({ role: 'CLIENT', mobileNumber: '+8801700000002' });
    expect(tx.clientProfile.create).toHaveBeenCalled();
    expect(tx.partnerProfile.create).not.toHaveBeenCalled();
  });

  it('keeps one role per phone number', async () => {
    const { service, tx } = buildCreate({ role: 'CLIENT' });
    await expect(service.create(partner)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it('wants the district and upazila together, and as a real pair', async () => {
    await expect(
      buildCreate(null).service.create({ ...partner, upazilaId: undefined }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      buildCreate(null, false).service.create(partner),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

type SpecialistDetails = {
  specialist?: {
    profileId: string;
    partner: unknown;
    orderCount: number;
    kinds: string[];
  };
};

describe('AdminMembersService.getDetails for a specialist', () => {
  const memberRow = {
    id: 't-user',
    role: 'SPECIALIST',
    status: 'ACTIVE',
    isRestricted: false,
    districtId: null,
    upazilaId: null,
    addresses: [],
    moderationLog: [],
  };

  function buildSpecialist(
    profile: object,
    reviews: object[] = [],
    // What they have ticked: the categories say which kinds of work this specialist does.
    skills: object[] = [],
  ) {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(memberRow) },
      specialistProfile: { upsert: jest.fn().mockResolvedValue(profile) },
      orderReview: { findMany: jest.fn().mockResolvedValue(reviews) },
      serviceAssignee: { findMany: jest.fn().mockResolvedValue(skills) },
    };
    return {
      service: new AdminMembersService(
        prisma as never,
        { getDistricts: () => [], getUpazilas: () => [] } as never,
        {} as never,
        {} as never,
      ),
      prisma,
    };
  }

  it('creates the missing specialist profile so a partner can be attached', async () => {
    const { service, prisma } = buildSpecialist({
      id: 'tp-1',
      lastLoginAt: null,
      partnerAgencyId: null,
      partnerAgency: null,
      _count: { orders: 0 },
    });
    const details = (await service.getDetails(
      't-user',
    )) as unknown as SpecialistDetails;
    expect(prisma.specialistProfile.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 't-user' },
        create: { userId: 't-user' },
      }),
    );
    expect(details.specialist).toMatchObject({
      profileId: 'tp-1',
      partner: null,
      orderCount: 0,
    });
  });

  it('names the partner the specialist works under', async () => {
    const { service } = buildSpecialist({
      id: 'tp-1',
      lastLoginAt: null,
      partnerAgencyId: 'pp-9',
      partnerAgency: {
        companyName: 'Ali Care',
        user: { name: 'Ali', username: null, mobileNumber: '+8801700000001' },
      },
      _count: { orders: 3 },
    });
    const details = (await service.getDetails(
      't-user',
    )) as unknown as SpecialistDetails;
    expect(details.specialist?.partner).toEqual({
      profileId: 'pp-9',
      name: 'Ali Care',
      mobileNumber: '+8801700000001',
    });
  });

  it('says which kinds of work they do, from what they have ticked (each kind once)', async () => {
    const digital = {
      service: { category: { kind: 'HOME', group: { kind: 'DIGITAL' } } },
    };
    const home = { service: { category: { kind: 'HOME', group: null } } };
    const { service } = buildSpecialist(
      {
        id: 'tp-1',
        lastLoginAt: null,
        partnerAgencyId: null,
        partnerAgency: null,
        _count: { orders: 0 },
      },
      [],
      // Two digital services and one Home & Field one: the category they sit under decides, not their own kind.
      [digital, digital, home],
    );
    const details = (await service.getDetails(
      't-user',
    )) as unknown as SpecialistDetails;
    expect(details.specialist?.kinds).toEqual(['DIGITAL', 'HOME']);
  });

  it("lists clients' reviews of the orders the specialist did", async () => {
    const { service, prisma } = buildSpecialist(
      {
        id: 'tp-1',
        lastLoginAt: null,
        partnerAgencyId: null,
        partnerAgency: null,
        _count: { orders: 1 },
      },
      [
        {
          orderId: 'o-1',
          rating: 5,
          comment: 'Good work',
          createdAt: new Date('2026-11-01'),
          order: { referenceCode: 'A94K2B' },
          client: { user: { name: 'Rahim', username: null } },
        },
      ],
    );
    const details = (await service.getDetails('t-user')) as unknown as {
      specialist: { reviews: unknown[] };
    };
    expect(prisma.orderReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { side: 'OF_PARTNER', order: { specialistId: 'tp-1' } },
      }),
    );
    expect(details.specialist.reviews).toEqual([
      {
        orderId: 'o-1',
        referenceCode: 'A94K2B',
        rating: 5,
        comment: 'Good work',
        createdAt: new Date('2026-11-01'),
        fromName: 'Rahim',
      },
    ]);
  });
});

describe('AdminMembersService company employee (Permanent)', () => {
  function buildEmployee(specialists: number) {
    const prisma = {
      partnerProfile: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'p1',
          _count: { specialistProfiles: specialists },
        }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const service = new AdminMembersService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );
    jest.spyOn(service, 'getDetails').mockResolvedValue({} as never);
    return { service, prisma };
  }

  it('turning it on sets commission 100%', async () => {
    const { service, prisma } = buildEmployee(0);
    await service.setCompanyEmployee('m1', true);
    expect(prisma.partnerProfile.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { isCompanyEmployee: true, commissionRate: 100 },
    });
  });

  it('turning it off goes back to the global commission', async () => {
    const { service, prisma } = buildEmployee(0);
    await service.setCompanyEmployee('m1', false);
    expect(prisma.partnerProfile.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { isCompanyEmployee: false, commissionRate: null },
    });
  });

  it('refuses while the partner still has specialists', async () => {
    const { service, prisma } = buildEmployee(2);
    await expect(service.setCompanyEmployee('m1', true)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.partnerProfile.update).not.toHaveBeenCalled();
  });
});

describe('AdminMembersService.create: the client’s home address', () => {
  function build() {
    const tx = {
      user: {
        create: jest.fn().mockResolvedValue({ id: 'u1', role: 'CLIENT' }),
      },
      clientProfile: { create: jest.fn() },
      userAddress: { create: jest.fn() },
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
    };
    const service = new AdminMembersService(
      prisma as never,
      { isValidLocation: () => true } as never,
      {} as never,
      {} as never,
    );
    return { service, tx };
  }

  it('is saved as their default address', async () => {
    const { service, tx } = build();
    await service.create({
      role: 'CLIENT',
      mobileNumber: '+8801700000000',
      address: ' House 9, Dhanmondi ',
    } as never);
    expect(tx.userAddress.create).toHaveBeenCalledWith({
      data: {
        userId: 'u1',
        addressText: 'House 9, Dhanmondi',
        isDefault: true,
      },
    });
  });

  it('writes no address when the form had none', async () => {
    const { service, tx } = build();
    await service.create({
      role: 'CLIENT',
      mobileNumber: '+8801700000000',
    } as never);
    expect(tx.userAddress.create).not.toHaveBeenCalled();
  });
});
