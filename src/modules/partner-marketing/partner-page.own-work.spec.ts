import { ServiceKind, UserStatus } from '@prisma/client';
import { PartnerPageService } from './partner-page.service';

/*
 * A partner's page shows **their own work and nobody else's** (owner, 2027-01-01). The client orders
 * straight off this list now, so a row that is not theirs would be an order they never agreed to take.
 *
 * The guarantee is in the query: the skills are read from `ServiceAssignee` by this user's id, with the
 * catalog's dead and deleted rows left out. This test holds that query still.
 */
function build() {
  const user = {
    id: 'u-p',
    name: 'Rahim',
    username: 'rahim',
    profilePhoto: null,
    isVerified: true,
    isPayVerified: false,
    createdAt: new Date('2026-01-01'),
    partnerProfile: {
      id: 'p1',
      kind: ServiceKind.DIGITAL,
      bio: null,
      companyName: null,
      level: 'LEVEL_0',
      rating: 0,
      totalCompletedOrders: 0,
      experienceYears: 2,
      isAvailable: true,
      showcase: null,
    },
  };
  const prisma = {
    user: { findFirst: jest.fn().mockResolvedValue(user) },
    serviceAssignee: {
      findMany: jest.fn().mockResolvedValue([
        {
          service: {
            id: 'svc-1',
            name: 'Logo',
            nameBn: null,
            categoryId: 'cat-1',
            imageUrl: null,
            basePrice: 1500,
            isFixedPrice: true,
          },
        },
      ]),
    },
    orderReview: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  return { service: new PartnerPageService(prisma as never), prisma };
}

describe("a partner's public page", () => {
  it('lists the work this partner switched on, and only that', async () => {
    const { service, prisma } = build();
    const page = await service.byUserId('u-p');

    expect(prisma.serviceAssignee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 'u-p',
          isActive: true,
          service: { isActive: true, isDeleted: false },
        },
      }),
    );
    expect(page.skills).toEqual([
      expect.objectContaining({
        id: 'svc-1',
        basePrice: 1500,
        categoryId: 'cat-1',
      }),
    ]);
  });

  it('is the same card by id as by name, and only for an open partner side', async () => {
    const { service, prisma } = build();
    const open = {
      status: UserStatus.ACTIVE,
      partnerProfile: { is: { partnerStatus: UserStatus.ACTIVE } },
    };

    await service.byUserId('u-p');
    expect(prisma.user.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { id: 'u-p', ...open } }),
    );

    await service.byUsername('rahim');
    expect(prisma.user.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { username: 'rahim', ...open } }),
    );
  });
});
