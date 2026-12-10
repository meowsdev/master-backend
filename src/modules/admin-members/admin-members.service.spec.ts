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
    providerProfile?: { id: string; providerStatus: string } | null;
  } | null = {},
) {
  const tx = {
    user: { update: jest.fn() },
    userModerationLog: { create: jest.fn() },
    refreshToken: { updateMany: jest.fn() },
    orderOffer: { updateMany: jest.fn() },
    providerProfile: { update: jest.fn() },
    customerProfile: { upsert: jest.fn() },
  };
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(
        member && {
          id: 'm1',
          role: 'PROVIDER',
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
    expect(tx.userModerationLog.create).toHaveBeenCalledWith({
      data: {
        userId: 'm1',
        actorId: 'admin-1',
        action: 'BLOCK',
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

describe('AdminMembersService.moderate on the provider side (owner, 2026-12-09)', () => {
  const profile = (providerStatus = 'ACTIVE') => ({ id: 'pp1', providerStatus });

  it('banning a provider closes only the provider side and leaves them a signed-in customer', async () => {
    const { service, tx } = build({ providerProfile: profile() });
    await service.moderate(admin, 'm1', 'BAN', 'fraud');
    expect(tx.providerProfile.update).toHaveBeenCalledWith({ where: { id: 'pp1' }, data: { providerStatus: 'BANNED' } });
    expect(tx.customerProfile.upsert).toHaveBeenCalled();
    expect(tx.user.update).toHaveBeenCalledWith({ where: { id: 'm1' }, data: { role: 'CUSTOMER' } });
    expect(tx.user.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: expect.anything() }) }));
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(tx.orderOffer.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { providerId: 'pp1', status: 'OFFERED' } }));
    expect(tx.userModerationLog.create).toHaveBeenCalledWith({ data: { userId: 'm1', actorId: 'admin-1', action: 'PROVIDER_BAN', reason: 'fraud' } });
  });

  it('blocking a provider is provider-side too, and still needs no admin', async () => {
    const { service, tx } = build({ providerProfile: profile() });
    await service.moderate(manager, 'm1', 'BLOCK');
    expect(tx.providerProfile.update).toHaveBeenCalledWith({ where: { id: 'pp1' }, data: { providerStatus: 'SUSPENDED' } });
  });

  it('unbanning the customer that remains reopens the provider side without changing the role', async () => {
    const { service, tx } = build({ role: 'CUSTOMER', providerProfile: profile('BANNED') });
    await service.moderate(admin, 'm1', 'UNBAN');
    expect(tx.providerProfile.update).toHaveBeenCalledWith({ where: { id: 'pp1' }, data: { providerStatus: 'ACTIVE' } });
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('banning the customer that remains bans the whole account, as before', async () => {
    const { service, tx } = build({ role: 'CUSTOMER', providerProfile: profile('BANNED') });
    await service.moderate(admin, 'm1', 'BAN');
    expect(tx.user.update).toHaveBeenCalledWith({ where: { id: 'm1' }, data: { status: 'BANNED' } });
    expect(tx.providerProfile.update).not.toHaveBeenCalled();
  });

  it('a provider-side ban is not turned into a block', async () => {
    const { service } = build({ role: 'CUSTOMER', providerProfile: profile('BANNED') });
    // A customer block is account-wide (the customer side), so it goes through the old path.
    await expect(service.moderate(admin, 'm1', 'BLOCK')).resolves.toBeDefined();
  });
});

describe('AdminMembersService.create', () => {
  function buildCreate(existing: { role: string } | null, validPair = true) {
    const tx = {
      user: {
        create: jest.fn().mockResolvedValue({ id: 'u-new', role: 'PROVIDER' }),
      },
      customerProfile: { create: jest.fn() },
      providerProfile: {
        create: jest.fn().mockResolvedValue({ id: 'pp-new' }),
      },
      providerServiceArea: { create: jest.fn() },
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
      service: new AdminMembersService(prisma as never, locations as never, {} as never, {} as never),
      tx,
    };
  }
  const provider = {
    role: 'PROVIDER' as const,
    mobileNumber: '+8801700000001',
    name: ' Ali ',
    companyName: 'Ali Care',
    districtId: 1,
    upazilaId: 10,
  };

  it('creates a provider with the profile and the upazila they take orders in', async () => {
    const { service, tx } = buildCreate(null);
    await service.create(provider);
    expect(tx.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          role: 'PROVIDER',
          status: 'ACTIVE',
          isVerified: true,
          name: 'Ali',
        }),
      }),
    );
    expect(tx.providerProfile.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { userId: 'u-new', companyName: 'Ali Care' },
      }),
    );
    expect(tx.providerServiceArea.create).toHaveBeenCalledWith({
      data: { providerId: 'pp-new', districtId: 1, upazilaId: 10 },
    });
  });

  it('creates a customer with a customer profile and no provider rows', async () => {
    const { service, tx } = buildCreate(null);
    await service.create({ role: 'CUSTOMER', mobileNumber: '+8801700000002' });
    expect(tx.customerProfile.create).toHaveBeenCalled();
    expect(tx.providerProfile.create).not.toHaveBeenCalled();
  });

  it('keeps one role per phone number', async () => {
    const { service, tx } = buildCreate({ role: 'CUSTOMER' });
    await expect(service.create(provider)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it('wants the district and upazila together, and as a real pair', async () => {
    await expect(
      buildCreate(null).service.create({ ...provider, upazilaId: undefined }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      buildCreate(null, false).service.create(provider),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

type TechnicianDetails = {
  technician?: { profileId: string; provider: unknown; orderCount: number };
};

describe('AdminMembersService.getDetails for a technician', () => {
  const memberRow = {
    id: 't-user',
    role: 'TECHNICIAN',
    status: 'ACTIVE',
    isRestricted: false,
    districtId: null,
    upazilaId: null,
    addresses: [],
    moderationLog: [],
  };

  function buildTechnician(profile: object, reviews: object[] = []) {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(memberRow) },
      technicianProfile: { upsert: jest.fn().mockResolvedValue(profile) },
      providerReview: { findMany: jest.fn().mockResolvedValue(reviews) },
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

  it('creates the missing technician profile so a provider can be attached', async () => {
    const { service, prisma } = buildTechnician({
      id: 'tp-1',
      lastLoginAt: null,
      providerAgencyId: null,
      providerAgency: null,
      _count: { orders: 0 },
    });
    const details = (await service.getDetails(
      't-user',
    )) as unknown as TechnicianDetails;
    expect(prisma.technicianProfile.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 't-user' },
        create: { userId: 't-user' },
      }),
    );
    expect(details.technician).toMatchObject({
      profileId: 'tp-1',
      provider: null,
      orderCount: 0,
    });
  });

  it('names the provider the technician works under', async () => {
    const { service } = buildTechnician({
      id: 'tp-1',
      lastLoginAt: null,
      providerAgencyId: 'pp-9',
      providerAgency: {
        companyName: 'Ali Care',
        user: { name: 'Ali', username: null, mobileNumber: '+8801700000001' },
      },
      _count: { orders: 3 },
    });
    const details = (await service.getDetails(
      't-user',
    )) as unknown as TechnicianDetails;
    expect(details.technician?.provider).toEqual({
      profileId: 'pp-9',
      name: 'Ali Care',
      mobileNumber: '+8801700000001',
    });
  });

  it("lists customers' reviews of the orders the technician did", async () => {
    const { service, prisma } = buildTechnician(
      {
        id: 'tp-1',
        lastLoginAt: null,
        providerAgencyId: null,
        providerAgency: null,
        _count: { orders: 1 },
      },
      [
        {
          orderId: 'o-1',
          customerRating: 5,
          reviewComment: 'ভালো কাজ',
          createdAt: new Date('2026-11-01'),
          order: { referenceCode: 'A94K2B' },
          customer: { user: { name: 'Rahim', username: null } },
        },
      ],
    );
    const details = (await service.getDetails('t-user')) as unknown as {
      technician: { reviews: unknown[] };
    };
    expect(prisma.providerReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { order: { technicianId: 'tp-1' } } }),
    );
    expect(details.technician.reviews).toEqual([
      {
        orderId: 'o-1',
        referenceCode: 'A94K2B',
        rating: 5,
        comment: 'ভালো কাজ',
        createdAt: new Date('2026-11-01'),
        fromName: 'Rahim',
      },
    ]);
  });
});

describe('AdminMembersService company employee (Permanent)', () => {
  function buildEmployee(technicians: number) {
    const prisma = {
      providerProfile: {
        findUnique: jest.fn().mockResolvedValue({ id: 'p1', _count: { technicianProfiles: technicians } }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const service = new AdminMembersService(prisma as never, {} as never, {} as never, {} as never);
    jest.spyOn(service, 'getDetails').mockResolvedValue({} as never);
    return { service, prisma };
  }

  it('turning it on sets commission 100%', async () => {
    const { service, prisma } = buildEmployee(0);
    await service.setCompanyEmployee('m1', true);
    expect(prisma.providerProfile.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { isCompanyEmployee: true, commissionRate: 100 } });
  });

  it('turning it off goes back to the global commission', async () => {
    const { service, prisma } = buildEmployee(0);
    await service.setCompanyEmployee('m1', false);
    expect(prisma.providerProfile.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { isCompanyEmployee: false, commissionRate: null } });
  });

  it('refuses while the provider still has technicians', async () => {
    const { service, prisma } = buildEmployee(2);
    await expect(service.setCompanyEmployee('m1', true)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.providerProfile.update).not.toHaveBeenCalled();
  });
});

describe('AdminMembersService.create: the customer’s home address', () => {
  function build() {
    const tx = {
      user: { create: jest.fn().mockResolvedValue({ id: 'u1', role: 'CUSTOMER' }) },
      customerProfile: { create: jest.fn() },
      userAddress: { create: jest.fn() },
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const service = new AdminMembersService(prisma as never, { isValidLocation: () => true } as never, {} as never, {} as never);
    return { service, tx };
  }

  it('is saved as their default address', async () => {
    const { service, tx } = build();
    await service.create({ role: 'CUSTOMER', mobileNumber: '+8801700000000', address: ' House 9, Dhanmondi ' } as never);
    expect(tx.userAddress.create).toHaveBeenCalledWith({
      data: { userId: 'u1', addressText: 'House 9, Dhanmondi', isDefault: true },
    });
  });

  it('writes no address when the form had none', async () => {
    const { service, tx } = build();
    await service.create({ role: 'CUSTOMER', mobileNumber: '+8801700000000' } as never);
    expect(tx.userAddress.create).not.toHaveBeenCalled();
  });
});
