import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ClientRatingService } from './client-rating.service';

const PARTNER = 'partner-user';
/** Completed an hour ago: the 72-hour review window is open. */
const RECENT = new Date(Date.now() - 60 * 60 * 1000);

function build(
  orderStatus = 'COMPLETED',
  createError?: Error,
  orderExtra: Record<string, unknown> = {},
) {
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'o1',
        orderStatus,
        completedAt: RECENT,
        reviewsPublishedAt: null,
        clientId: 'c1',
        partner: { userId: PARTNER },
        specialist: null,
        ...orderExtra,
      }),
    },
    orderReview: {
      findUnique: jest.fn(),
      create: jest.fn(() =>
        createError
          ? Promise.reject(createError)
          : Promise.resolve({ id: 'r1' }),
      ),
    },
  };
  const publishing = { publishIfBoth: jest.fn() };
  return {
    service: new ClientRatingService(prisma as never, publishing as never),
    prisma,
    publishing,
  };
}

describe('ClientRatingService', () => {
  it('lets only the partner handling the order rate the client', async () => {
    const { service } = build();
    await expect(
      service.rate('o1', { rating: 5 }, 'someone-else'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses before the order is completed', async () => {
    const { service } = build('IN_PROGRESS');
    await expect(
      service.rate('o1', { rating: 5 }, PARTNER),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('saves the rating unpublished, then publishes if the client already reviewed', async () => {
    const { service, prisma, publishing } = build();
    await service.rate('o1', { rating: 4, comment: ' polite ' }, PARTNER);
    expect(prisma.orderReview.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          orderId: 'o1',
          side: 'OF_CLIENT',
          clientId: 'c1',
          ratedById: PARTNER,
          rating: 4,
          comment: 'polite',
        },
      }),
    );
    expect(publishing.publishIfBoth).toHaveBeenCalledWith('o1');
  });

  it('refuses after the 72 hours, or once the reviews were published', async () => {
    const late = build('COMPLETED', undefined, {
      completedAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
    });
    await expect(
      late.service.rate('o1', { rating: 5 }, PARTNER),
    ).rejects.toThrow('review time for this order is over');
    const published = build('COMPLETED', undefined, {
      reviewsPublishedAt: new Date(),
    });
    await expect(
      published.service.rate('o1', { rating: 5 }, PARTNER),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(published.prisma.orderReview.create).not.toHaveBeenCalled();
  });

  it('rejects a second rating for the same order', async () => {
    const duplicate = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: 'x',
    });
    const { service } = build('COMPLETED', duplicate);
    await expect(
      service.rate('o1', { rating: 5 }, PARTNER),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses a phone number in the comment', async () => {
    const { service } = build();
    await expect(
      service.rate('o1', { rating: 5, comment: 'call 01711111111' }, PARTNER),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ClientRatingService: one rating for the partner side', () => {
  const SPECIALIST = 'tech-user';

  function buildTeam() {
    const prisma = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          orderStatus: 'COMPLETED',
          completedAt: RECENT,
          reviewsPublishedAt: null,
          clientId: 'c1',
          partner: { userId: PARTNER },
          specialist: { userId: SPECIALIST },
        }),
      },
      orderReview: {
        create: jest.fn().mockResolvedValue({ id: 'r1' }),
        findUnique: jest.fn().mockResolvedValue({
          orderId: 'o1',
          rating: 5,
          comment: null,
          ratedById: SPECIALIST,
        }),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          name: 'Karim',
          username: null,
          role: 'SPECIALIST',
        }),
      },
    };
    return {
      service: new ClientRatingService(
        prisma as never,
        { publishIfBoth: jest.fn() } as never,
      ),
      prisma,
    };
  }

  it("lets the order's specialist rate the client too", async () => {
    const { service, prisma } = buildTeam();
    await service.rate('o1', { rating: 5 }, SPECIALIST);
    expect(prisma.orderReview.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ratedById: SPECIALIST }),
      }),
    );
  });

  it('shows the partner that their specialist already rated, and by whom', async () => {
    const { service } = buildTeam();
    const found = await service.find('o1', PARTNER);
    expect(found?.ratedBy).toEqual({
      name: 'Karim',
      role: 'SPECIALIST',
      isMe: false,
    });
  });
});
