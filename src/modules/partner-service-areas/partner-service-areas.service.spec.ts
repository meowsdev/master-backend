import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PartnerServiceAreasService } from './partner-service-areas.service';

function build(options: { hasProfile?: boolean; validPair?: boolean } = {}) {
  const prisma = {
    partnerProfile: {
      findUnique: jest
        .fn()
        .mockResolvedValue(options.hasProfile === false ? null : { id: 'p1' }),
    },
    partnerServiceArea: {
      findMany: jest.fn().mockResolvedValue([{ districtId: 1, upazilaId: 10 }]),
      deleteMany: jest.fn().mockReturnValue('delete'),
      createMany: jest.fn().mockReturnValue('create'),
    },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const locations = {
    isValidLocation: jest.fn().mockReturnValue(options.validPair ?? true),
  };
  return {
    service: new PartnerServiceAreasService(
      prisma as never,
      locations as never,
    ),
    prisma,
  };
}

describe('PartnerServiceAreasService', () => {
  it('finds the partner from the session user, never from the request', async () => {
    const { service, prisma } = build();
    await service.list('user-1');
    expect(prisma.partnerProfile.findUnique).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      select: { id: true },
    });
  });

  it('turns away a user who has no partner profile', async () => {
    const { service } = build({ hasProfile: false });
    await expect(service.list('user-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rejects an upazila that is not in the district', async () => {
    const { service, prisma } = build({ validPair: false });
    await expect(
      service.replace('user-1', [{ districtId: 1, upazilaId: 99 }]),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('replaces the whole set at once and drops duplicate upazilas', async () => {
    const { service, prisma } = build();
    await service.replace('user-1', [
      { districtId: 1, upazilaId: 10 },
      { districtId: 1, upazilaId: 10 },
      { districtId: 1, upazilaId: 11 },
    ]);
    expect(prisma.partnerServiceArea.createMany).toHaveBeenCalledWith({
      data: [
        { partnerId: 'p1', districtId: 1, upazilaId: 10 },
        { partnerId: 'p1', districtId: 1, upazilaId: 11 },
      ],
    });
    expect(prisma.$transaction).toHaveBeenCalledWith(['delete', 'create']);
  });
});
