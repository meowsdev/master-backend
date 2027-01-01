import { ServiceKind, UserStatus } from '@prisma/client';
import { PartnerPageService } from './partner-page.service';

/*
 * A partner's page shows **their own work and nobody else's** (owner, 2027-01-01). The client orders
 * straight off this list now, so a row that is not theirs would be an order they never agreed to take.
 *
 * The guarantee is in the query: the skills are read from `ServiceAssignee` by this user's id, with the
 * catalog's dead and deleted rows left out. This test holds that query still.
 */
function build(showcase: unknown = null, reviews: unknown[] = []) {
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
      showcase,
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
      findMany: jest.fn().mockResolvedValue(reviews),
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

  /*
   * No way off the platform (owner, 2027-01-01): a client who reads a partner's Facebook page or website
   * can hire them next time without us, and then neither side has an order, an agreed price or a record.
   * The page carries the work; the contact stays in the app.
   */
  it('publishes their work but none of their outside links', async () => {
    const { service } = build({
      about: 'I fix air conditioners.',
      introVideoUrl: null,
      works: [
        {
          kind: 'PROJECT',
          title: 'Office job',
          text: 'Ten units',
          url: 'https://rahim.example/job',
        },
      ],
      links: [
        { label: 'Facebook', url: 'https://facebook.com/rahim' },
        { label: 'Website', url: 'https://rahim.example' },
      ],
    });

    const page = await service.byUserId('u-p');

    // What they wrote still shows; only the ways to reach them off the app are gone.
    expect(page.showcase.about).toBe('I fix air conditioners.');
    expect(page.showcase.links).toEqual([]);
    expect(page.showcase.works).toEqual([
      { kind: 'PROJECT', title: 'Office job', text: 'Ten units', url: null },
    ]);
  });

  /*
   * A review with no face and no name reads like something we wrote ourselves (owner, 2027-01-01), so the
   * page says who said it, what it was for and when -- the first name only, as every review list in the app
   * does, never the client's full name.
   */
  it('says who wrote each review and what it was for', async () => {
    const { service } = build(null, [
      {
        id: 'r1',
        rating: 5,
        comment: 'On time and tidy.',
        publishedAt: new Date('2026-12-20'),
        client: {
          user: { name: 'Asaduzzaman Khan', profilePhoto: 'photo.jpg' },
        },
        order: {
          completedAt: new Date('2026-12-18'),
          category: { name: 'AC Doctor', nameBn: null },
        },
      },
    ]);

    const [review] = (await service.byUserId('u-p')).reviews;

    expect(review).toEqual({
      id: 'r1',
      rating: 5,
      comment: 'On time and tidy.',
      at: new Date('2026-12-20'),
      reviewerName: 'Asaduzzaman',
      reviewerPicture: 'photo.jpg',
      serviceName: 'AC Doctor',
      serviceNameBn: null,
    });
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
