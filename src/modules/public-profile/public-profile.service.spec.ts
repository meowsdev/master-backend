import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PublicProfileService } from './public-profile.service';

const partner = {
  id: 'p-user',
  name: 'Rahim',
  username: null,
  profilePhoto: null,
  role: UserRole.PARTNER,
  districtId: 1,
  upazilaId: 2,
  partnerProfile: {
    id: 'p-prof',
    rating: 4.5,
    companyName: null,
    level: 'TOP_RATED',
    kind: 'HOME',
  },
  clientProfile: null,
};

function makePrisma(sharedOrder: boolean) {
  return {
    user: { findUnique: jest.fn().mockResolvedValue(partner) },
    order: {
      findFirst: jest.fn().mockResolvedValue(sharedOrder ? { id: 'o1' } : null),
      count: jest.fn().mockResolvedValue(3),
    },
    orderReview: {
      count: jest.fn().mockResolvedValue(1),
      findMany: jest.fn().mockResolvedValue([]),
    },
    serviceAssignee: {
      findMany: jest.fn().mockResolvedValue([
        {
          service: {
            id: 's1',
            name: 'AC Doctor',
            nameBn: null,
            category: { id: 'm1', name: 'AC Service' },
          },
        },
      ]),
    },
    partnerServiceArea: {
      findMany: jest.fn().mockResolvedValue([{ districtId: 1, upazilaId: 2 }]),
    },
  };
}

describe('PublicProfileService', () => {
  it('refuses a client who shares no order with the partner', async () => {
    const service = new PublicProfileService(makePrisma(false) as never);
    await expect(
      service.get({ id: 'c-user', role: UserRole.CLIENT }, 'p-user'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('shows services, areas and rating to someone in the same order, and only public reviews', async () => {
    const prisma = makePrisma(true);
    const profile = await new PublicProfileService(prisma as never).get(
      { id: 'c-user', role: UserRole.CLIENT },
      'p-user',
    );
    expect(profile.services).toHaveLength(1);
    expect(profile.areas).toEqual([{ districtId: 1, upazilaId: 2 }]);
    // The client sees which level of partner this is.
    expect(profile.level).toBe('TOP_RATED');
    // Home & Field or Digital: the panel hides the service areas of a digital partner.
    expect(profile.kind).toBe('HOME');
    expect(profile.stats).toMatchObject({
      rating: 4.5,
      count: 1,
      completedOrders: 3,
    });
    expect(prisma.orderReview.count).toHaveBeenCalledWith({
      // Hidden by an admin, or not published yet (blind review): not shown.
      where: {
        side: 'OF_PARTNER',
        partnerId: 'p-prof',
        isPublic: true,
        publishedAt: { not: null },
      },
    });
  });

  it('lets staff open anyone without a shared order', async () => {
    const prisma = makePrisma(false);
    await new PublicProfileService(prisma as never).get(
      { id: 'a-user', role: UserRole.ADMIN },
      'p-user',
    );
    expect(prisma.order.findFirst).not.toHaveBeenCalled();
  });
});
