import {
  ReviewPublishingService,
  REVIEW_WINDOW_MS,
  reviewWindowEndsAt,
} from './review-publishing';
import { OrderViewInterceptor } from '../orders/order-view';
import { lastValueFrom, of } from 'rxjs';

const NOW = new Date('2026-12-08T12:00:00Z');

function build({ claimed = 1, stars = 2, withRating = true } = {}) {
  const tx = {
    order: { updateMany: jest.fn().mockResolvedValue({ count: claimed }) },
    orderReview: {
      updateMany: jest.fn(),
      findMany: jest.fn().mockResolvedValue([
        {
          side: 'OF_PARTNER',
          partnerId: 'pp-1',
          clientId: 'cp-1',
          rating: stars,
        },
        ...(withRating
          ? [
              {
                side: 'OF_CLIENT',
                partnerId: null,
                clientId: 'cp-1',
                rating: 3,
              },
            ]
          : []),
      ]),
      // The partner's average and the client's are the same call on the same table, told apart by `side`.
      aggregate: jest.fn(({ where }: { where: { side: string } }) =>
        Promise.resolve({
          _avg: { rating: where.side === 'OF_PARTNER' ? 3 : 4 },
        }),
      ),
    },
    partnerProfile: { update: jest.fn() },
    clientProfile: { update: jest.fn() },
    activeChatSlot: { updateMany: jest.fn() },
  };
  const prisma = {
    orderReview: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          withRating
            ? [{ side: 'OF_PARTNER' }, { side: 'OF_CLIENT' }]
            : [{ side: 'OF_PARTNER' }],
        ),
    },
    order: {
      findMany: jest.fn().mockResolvedValue([{ id: 'o1' }, { id: 'o2' }]),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  return { service: new ReviewPublishingService(prisma as never), prisma, tx };
}

describe('publishing blind reviews', () => {
  it('publishes both at once when both sides reviewed', async () => {
    const { service, tx } = build();
    await service.publishIfBoth('o1');
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'o1', reviewsPublishedAt: null },
      }),
    );
    // Both sides in one statement now that they are rows of one table.
    expect(tx.orderReview.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orderId: 'o1', publishedAt: null } }),
    );
    expect(tx.orderReview.updateMany).toHaveBeenCalledTimes(1);
  });

  it('waits while only one side reviewed', async () => {
    const { service, tx } = build({ withRating: false });
    await service.publishIfBoth('o1');
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('on publishing: both averages follow, and a low review closes the chat', async () => {
    const { service, tx } = build({ stars: 2 });
    await expect(service.publish('o1', NOW)).resolves.toBe(true);
    expect(
      (tx.orderReview.aggregate.mock.calls as unknown[][])[0][0],
    ).toMatchObject({
      where: {
        side: 'OF_PARTNER',
        partnerId: 'pp-1',
        publishedAt: { not: null },
      },
    });
    expect(tx.partnerProfile.update).toHaveBeenCalledWith({
      where: { id: 'pp-1' },
      data: { rating: 3 },
    });
    expect(tx.clientProfile.update).toHaveBeenCalledWith({
      where: { id: 'cp-1' },
      data: { rating: 4 },
    });
    expect(tx.activeChatSlot.updateMany).toHaveBeenCalled();
  });

  it('a good review keeps the chat', async () => {
    const { service, tx } = build({ stars: 5 });
    await service.publish('o1', NOW);
    expect(tx.activeChatSlot.updateMany).not.toHaveBeenCalled();
  });

  it('publishes only once', async () => {
    const { service, tx } = build({ claimed: 0 });
    await expect(service.publish('o1', NOW)).resolves.toBe(false);
    expect(tx.orderReview.updateMany).not.toHaveBeenCalled();
  });

  it('the clock publishes orders whose 72 hours are over', async () => {
    const { service, prisma } = build();
    await expect(service.publishDue(NOW)).resolves.toBe(2);
    expect(
      (
        (prisma.order.findMany.mock.calls as unknown[][])[0][0] as {
          where: unknown;
        }
      ).where,
    ).toEqual({
      orderStatus: 'COMPLETED',
      reviewsPublishedAt: null,
      completedAt: { lte: new Date(NOW.getTime() - REVIEW_WINDOW_MS) },
    });
  });

  it('the window ends 72 hours after completion', () => {
    expect(
      reviewWindowEndsAt({
        orderStatus: 'COMPLETED',
        completedAt: NOW,
      })?.toISOString(),
    ).toBe('2026-12-11T12:00:00.000Z');
    expect(
      reviewWindowEndsAt({ orderStatus: 'IN_PROGRESS', completedAt: NOW }),
    ).toBeNull();
  });
});

describe("an order's reviews, as each viewer gets them", () => {
  /** One stored row of each side, as the order include now fetches them. */
  const reviewRow = {
    id: 'r1',
    orderId: 'o1',
    side: 'OF_PARTNER',
    partnerId: 'pp-1',
    clientId: 'cp-1',
    ratedById: null,
    rating: 2,
    comment: 'Was late',
    partnerRating: null,
    continueWithPartner: false,
    isPublic: true,
    moderationStatus: 'APPROVED',
    status: 'ACTIVE',
    publishedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const ratingRow = {
    ...reviewRow,
    id: 'r2',
    side: 'OF_CLIENT',
    partnerId: null,
    ratedById: 'u-partner',
    rating: 3,
    comment: 'Troublesome',
  };
  /** The two objects the app reads, which the answer must keep sending whatever the table looks like. */
  const asReview = (row: typeof reviewRow) => ({
    id: row.id,
    orderId: row.orderId,
    partnerId: row.partnerId,
    clientId: row.clientId,
    clientRating: row.rating,
    partnerRating: row.partnerRating,
    reviewComment: row.comment,
    continueWithPartner: row.continueWithPartner,
    isPublic: row.isPublic,
    moderationStatus: row.moderationStatus,
    status: row.status,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
  const asRating = (row: typeof ratingRow) => ({
    rating: row.rating,
    comment: row.comment,
    createdAt: row.createdAt,
    publishedAt: row.publishedAt,
  });
  const unpublishedReview = asReview(reviewRow);
  const unpublishedRating = asRating(ratingRow);
  const order = {
    referenceCode: 'A1B2C3',
    orderStatus: 'COMPLETED',
    completedAt: NOW,
    reviews: [reviewRow, ratingRow],
  };

  async function viewAs(role?: string, body: object = order) {
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ user: role ? { id: 'u1', role } : undefined }),
      }),
    };
    return (await lastValueFrom(
      new OrderViewInterceptor().intercept(context as never, {
        handle: () => of(body),
      }),
    )) as Record<string, unknown>;
  }

  it('the client sees their own review, not the partner side rating, but knows it exists', async () => {
    const view = await viewAs('CLIENT');
    expect(view.partnerReview).toEqual(unpublishedReview);
    expect(view.clientRating).toBeNull();
    expect(view.counterpartReviewed).toBe(true);
    expect(view.reviewWindowEndsAt).toBe('2026-12-11T12:00:00.000Z');
  });

  it("the partner and specialist see their own rating, not the client's review", async () => {
    for (const role of ['PARTNER', 'SPECIALIST']) {
      const view = await viewAs(role);
      expect(view.clientRating).toEqual(unpublishedRating);
      expect(view.partnerReview).toBeNull();
      expect(view.counterpartReviewed).toBe(true);
    }
  });

  it('staff see both', async () => {
    const view = await viewAs('ADMIN');
    expect(view.partnerReview).toEqual(unpublishedReview);
    expect(view.clientRating).toEqual(unpublishedRating);
  });

  it('once published everyone sees both', async () => {
    const published = {
      ...order,
      reviews: [
        { ...reviewRow, publishedAt: NOW },
        { ...ratingRow, publishedAt: NOW },
      ],
    };
    const view = await viewAs('PARTNER', published);
    expect(view.partnerReview).toEqual({
      ...unpublishedReview,
      publishedAt: NOW,
    });
    const clientView = await viewAs('CLIENT', published);
    expect(clientView.clientRating).toEqual({
      ...unpublishedRating,
      publishedAt: NOW,
    });
  });

  it('someone without a role sees nothing unpublished', async () => {
    const view = await viewAs(undefined);
    expect(view.partnerReview).toBeNull();
    expect(view.clientRating).toBeNull();
  });

  it('lists are filtered row by row', async () => {
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 'u1', role: 'PARTNER' } }),
      }),
    };
    const list = (await lastValueFrom(
      new OrderViewInterceptor().intercept(context as never, {
        handle: () => of([order]),
      }),
    ))!;
    expect(
      (list as Array<Record<string, unknown>>)[0].partnerReview,
    ).toBeNull();
  });
});
