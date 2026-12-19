import { ConflictException, NotFoundException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { SpecialistProfileService } from './specialist-profile.service';

/** Only the district / upazila check is used here; every pair in these tests is a valid one. */
const locations = { isValidLocation: () => true };

function build(existingUser: unknown, agencyExists = true) {
  const createdUser = { id: 'new-user' };
  const tx = {
    user: { create: jest.fn().mockResolvedValue(createdUser) },
    specialistProfile: {
      create: jest.fn().mockResolvedValue({ id: 'profile-1' }),
    },
  };
  const prisma = {
    partnerProfile: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          agencyExists
            ? { id: 'agency-1', user: { role: UserRole.PARTNER } }
            : null,
        ),
    },
    user: { findUnique: jest.fn().mockResolvedValue(existingUser) },
    $transaction: jest.fn((run) => run(tx)),
  };
  return {
    service: new SpecialistProfileService(prisma as never, locations as never),
    tx,
  };
}

describe('SpecialistProfileService.createByAdmin', () => {
  const dto = {
    mobileNumber: '+8801700000000',
    name: 'Rahim',
    partnerAgencyId: 'agency-1',
  };

  it('creates a SPECIALIST user and profile for a new number', async () => {
    const { service, tx } = build(null);
    await service.createByAdmin(dto);
    expect(tx.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        role: UserRole.SPECIALIST,
        status: 'ACTIVE',
        isVerified: true,
      }),
    });
    expect(tx.specialistProfile.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'new-user',
          partnerAgencyId: 'agency-1',
        }),
      }),
    );
  });

  it('refuses a number that already belongs to another role (one role per number)', async () => {
    const { service, tx } = build({
      id: 'u1',
      role: UserRole.CLIENT,
      specialistProfile: null,
    });
    await expect(service.createByAdmin(dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it('refuses a number that is already a specialist', async () => {
    const { service } = build({
      id: 'u1',
      role: UserRole.SPECIALIST,
      specialistProfile: { id: 'p' },
    });
    await expect(service.createByAdmin(dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('refuses an unknown partner agency', async () => {
    const { service } = build(null, false);
    await expect(service.createByAdmin(dto)).rejects.toThrow(
      /Partner agency not found/,
    );
  });
});

describe('SpecialistProfileService.assignAgency', () => {
  function buildAssign(options: {
    currentAgency: string | null;
    activeJobs: number;
  }) {
    const prisma = {
      specialistProfile: {
        findUnique: jest.fn().mockResolvedValue({
          id: 't1',
          partnerAgencyId: options.currentAgency,
        }),
        update: jest.fn().mockResolvedValue({ id: 't1' }),
      },
      partnerProfile: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'agency-2',
          user: { role: UserRole.PARTNER },
        }),
      },
      order: { count: jest.fn().mockResolvedValue(options.activeJobs) },
    };
    return {
      service: new SpecialistProfileService(
        prisma as never,
        locations as never,
      ),
      prisma,
    };
  }

  it('moves a specialist who has no job running', async () => {
    const { service, prisma } = buildAssign({
      currentAgency: 'agency-1',
      activeJobs: 0,
    });
    await service.assignAgency('t1', 'agency-2');
    expect(prisma.specialistProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { partnerAgencyId: 'agency-2' } }),
    );
  });

  it('refuses to move a specialist in the middle of a job', async () => {
    const { service, prisma } = buildAssign({
      currentAgency: 'agency-1',
      activeJobs: 2,
    });
    await expect(service.assignAgency('t1', 'agency-2')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.specialistProfile.update).not.toHaveBeenCalled();
  });

  it('does not count jobs when the partner stays the same', async () => {
    const { service, prisma } = buildAssign({
      currentAgency: 'agency-2',
      activeJobs: 5,
    });
    await service.assignAgency('t1', 'agency-2');
    expect(prisma.order.count).not.toHaveBeenCalled();
  });
});

describe('SpecialistProfileService partner check', () => {
  it('only puts a specialist under a real partner, not a stray profile of another role', async () => {
    const prisma = {
      specialistProfile: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 't1', partnerAgencyId: null }),
        update: jest.fn(),
      },
      partnerProfile: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'agency-9',
          user: { role: UserRole.CLIENT },
        }),
      },
      order: { count: jest.fn().mockResolvedValue(0) },
    };
    const service = new SpecialistProfileService(
      prisma as never,
      locations as never,
    );
    await expect(service.assignAgency('t1', 'agency-9')).rejects.toThrow(
      'Partner agency not found',
    );
    expect(prisma.specialistProfile.update).not.toHaveBeenCalled();
  });
});

describe('SpecialistProfileService.addToMyTeam (partner)', () => {
  const dto = { mobileNumber: '+8801700000000', name: '  Rahim  ' };

  function buildTeam(existingUser: unknown) {
    const tx = {
      user: { create: jest.fn().mockResolvedValue({ id: 'new-user' }) },
      specialistProfile: {
        create: jest.fn().mockResolvedValue({ id: 'profile-1' }),
        update: jest.fn().mockResolvedValue({ id: 'profile-old' }),
      },
    };
    const prisma = {
      partnerProfile: {
        findUnique: jest.fn().mockResolvedValue({ id: 'my-agency' }),
      },
      user: { findFirst: jest.fn().mockResolvedValue(existingUser) },
      $transaction: jest.fn((run) => run(tx)),
    };
    return {
      service: new SpecialistProfileService(
        prisma as never,
        locations as never,
      ),
      tx,
      prisma,
    };
  }

  it('creates a specialist under the signed-in partner only', async () => {
    const { service, tx } = buildTeam(null);
    await service.addToMyTeam('partner-user', dto);
    expect(tx.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'Rahim',
        role: UserRole.SPECIALIST,
      }),
    });
    expect(tx.specialistProfile.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'new-user',
        partnerAgencyId: 'my-agency',
      }),
    });
  });

  it('finds the number however it was stored', async () => {
    const { service, prisma } = buildTeam(null);
    await service.addToMyTeam('partner-user', dto);
    expect(prisma.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          mobileNumber: {
            in: ['+8801700000000', '8801700000000', '01700000000'],
          },
        },
      }),
    );
  });

  it('takes in a specialist who has no partner yet', async () => {
    const { service, tx } = buildTeam({
      id: 'u1',
      role: UserRole.SPECIALIST,
      specialistProfile: { id: 'profile-old', partnerAgencyId: null },
    });
    await service.addToMyTeam('partner-user', dto);
    expect(tx.specialistProfile.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'profile-old' },
        data: expect.objectContaining({ partnerAgencyId: 'my-agency' }),
      }),
    );
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it("never takes another partner's specialist", async () => {
    const { service, tx } = buildTeam({
      id: 'u1',
      role: UserRole.SPECIALIST,
      specialistProfile: { id: 'p', partnerAgencyId: 'other-agency' },
    });
    await expect(service.addToMyTeam('partner-user', dto)).rejects.toThrow(
      'another partner',
    );
    expect(tx.specialistProfile.update).not.toHaveBeenCalled();
  });

  it('refuses a number that has another role', async () => {
    const { service } = buildTeam({
      id: 'u1',
      role: UserRole.CLIENT,
      specialistProfile: null,
    });
    await expect(
      service.addToMyTeam('partner-user', dto),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('SpecialistProfileService.removeFromMyTeam (partner)', () => {
  function buildRemove(options: { agency: string | null; activeJobs: number }) {
    const prisma = {
      partnerProfile: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'my-agency', isCompanyEmployee: false }),
      },
      specialistProfile: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 't1', partnerAgencyId: options.agency }),
        update: jest.fn().mockResolvedValue({ id: 't1' }),
      },
      order: { count: jest.fn().mockResolvedValue(options.activeJobs) },
    };
    return {
      service: new SpecialistProfileService(
        prisma as never,
        locations as never,
      ),
      prisma,
    };
  }

  it('takes an idle specialist out of the team without deleting the account', async () => {
    const { service, prisma } = buildRemove({
      agency: 'my-agency',
      activeJobs: 0,
    });
    await service.removeFromMyTeam('partner-user', 't1');
    expect(prisma.specialistProfile.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { partnerAgencyId: null },
    });
  });

  it('refuses while the specialist has a job running', async () => {
    const { service, prisma } = buildRemove({
      agency: 'my-agency',
      activeJobs: 1,
    });
    await expect(
      service.removeFromMyTeam('partner-user', 't1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.specialistProfile.update).not.toHaveBeenCalled();
  });

  it("never touches another partner's specialist", async () => {
    const { service, prisma } = buildRemove({
      agency: 'other-agency',
      activeJobs: 0,
    });
    await expect(
      service.removeFromMyTeam('partner-user', 't1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.specialistProfile.update).not.toHaveBeenCalled();
  });
});

describe("createByAdmin: the form's own fields (area, address, expertise)", () => {
  const dto = {
    mobileNumber: '+8801700000000',
    name: 'Rahim',
    districtId: 1,
    upazilaId: 12,
    address: 'House 12, Road 3, Mirpur',
    serviceIds: ['s1', 's2'],
  };

  function build() {
    const tx = {
      user: {
        create: jest.fn().mockResolvedValue({ id: 'new-user' }),
        update: jest.fn(),
      },
      userAddress: { create: jest.fn() },
      service: { findMany: jest.fn().mockResolvedValue([{ id: 's1' }]) },
      serviceAssignee: { upsert: jest.fn() },
      specialistProfile: {
        create: jest.fn().mockResolvedValue({ id: 'profile-1' }),
      },
    };
    const prisma = {
      partnerProfile: { findUnique: jest.fn() },
      user: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((run: (tx: unknown) => unknown) => run(tx)),
    };
    return {
      service: new SpecialistProfileService(
        prisma as never,
        locations as never,
      ),
      tx,
    };
  }

  it('saves the home area on the account, the address as the default one, and only real services', async () => {
    const { service, tx } = build();
    await service.createByAdmin(dto);
    expect(tx.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ districtId: 1, upazilaId: 12 }),
    });
    expect(tx.userAddress.create).toHaveBeenCalledWith({
      data: {
        userId: 'new-user',
        addressText: 'House 12, Road 3, Mirpur',
        isDefault: true,
      },
    });
    expect(tx.serviceAssignee.upsert).toHaveBeenCalledTimes(1);
    expect(tx.serviceAssignee.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: { userId: 'new-user', serviceId: 's1' },
      }),
    );
  });

  it('refuses a district without its upazila', async () => {
    const { service } = build();
    await expect(
      service.createByAdmin({ ...dto, upazilaId: undefined }),
    ).rejects.toThrow('Send the district and the upazila together');
  });

  it('refuses an upazila that is not in the district', async () => {
    const prisma = {
      partnerProfile: { findUnique: jest.fn() },
      user: { findUnique: jest.fn() },
      $transaction: jest.fn(),
    };
    const service = new SpecialistProfileService(
      prisma as never,
      { isValidLocation: () => false } as never,
    );
    await expect(service.createByAdmin(dto as never)).rejects.toThrow(
      'The upazila does not belong to the district',
    );
  });
});
