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
    providerReview: {
      updateMany: jest.fn(),
      findUnique: jest.fn().mockResolvedValue({
        providerId: 'pp-1',
        customerId: 'cp-1',
        customerRating: stars,
      }),
      aggregate: jest.fn().mockResolvedValue({ _avg: { customerRating: 3 } }),
    },
    customerRating: {
      updateMany: jest.fn(),
      findUnique: jest
        .fn()
        .mockResolvedValue(withRating ? { customerId: 'cp-1' } : null),
      aggregate: jest.fn().mockResolvedValue({ _avg: { rating: 4 } }),
    },
    providerProfile: { update: jest.fn() },
    customerProfile: { update: jest.fn() },
    activeChatSlot: { updateMany: jest.fn() },
    customerRetention: { updateMany: jest.fn() },
  };
  const prisma = {
    providerReview: { count: jest.fn().mockResolvedValue(1) },
    customerRating: { count: jest.fn().mockResolvedValue(withRating ? 1 : 0) },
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
    expect(tx.providerReview.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orderId: 'o1', publishedAt: null } }),
    );
    expect(tx.customerRating.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orderId: 'o1', publishedAt: null } }),
    );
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
      (tx.providerReview.aggregate.mock.calls as unknown[][])[0][0],
    ).toMatchObject({
      where: { providerId: 'pp-1', publishedAt: { not: null } },
    });
    expect(tx.providerProfile.update).toHaveBeenCalledWith({
      where: { id: 'pp-1' },
      data: { rating: 3 },
    });
    expect(tx.customerProfile.update).toHaveBeenCalledWith({
      where: { id: 'cp-1' },
      data: { rating: 4 },
    });
    expect(tx.activeChatSlot.updateMany).toHaveBeenCalled();
    expect(tx.customerRetention.updateMany).toHaveBeenCalled();
  });

  it('a good review keeps the chat', async () => {
    const { service, tx } = build({ stars: 5 });
    await service.publish('o1', NOW);
    expect(tx.activeChatSlot.updateMany).not.toHaveBeenCalled();
  });

  it('publishes only once', async () => {
    const { service, tx } = build({ claimed: 0 });
    await expect(service.publish('o1', NOW)).resolves.toBe(false);
    expect(tx.providerReview.updateMany).not.toHaveBeenCalled();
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
  const unpublishedReview = {
    customerRating: 2,
    reviewComment: 'দেরি করেছে',
    publishedAt: null,
  };
  const unpublishedRating = { rating: 3, comment: 'ঝামেলা', publishedAt: null };
  const order = {
    referenceCode: 'A1B2C3',
    orderStatus: 'COMPLETED',
    completedAt: NOW,
    providerReview: unpublishedReview,
    customerRating: unpublishedRating,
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

  it('the customer sees their own review, not the provider side rating, but knows it exists', async () => {
    const view = await viewAs('CUSTOMER');
    expect(view.providerReview).toEqual(unpublishedReview);
    expect(view.customerRating).toBeNull();
    expect(view.counterpartReviewed).toBe(true);
    expect(view.reviewWindowEndsAt).toBe('2026-12-11T12:00:00.000Z');
  });

  it("the provider and technician see their own rating, not the customer's review", async () => {
    for (const role of ['PROVIDER', 'TECHNICIAN']) {
      const view = await viewAs(role);
      expect(view.customerRating).toEqual(unpublishedRating);
      expect(view.providerReview).toBeNull();
      expect(view.counterpartReviewed).toBe(true);
    }
  });

  it('staff see both', async () => {
    const view = await viewAs('ADMIN');
    expect(view.providerReview).toEqual(unpublishedReview);
    expect(view.customerRating).toEqual(unpublishedRating);
  });

  it('once published everyone sees both', async () => {
    const published = {
      ...order,
      providerReview: { ...unpublishedReview, publishedAt: NOW },
      customerRating: { ...unpublishedRating, publishedAt: NOW },
    };
    const view = await viewAs('PROVIDER', published);
    expect(view.providerReview).toEqual(published.providerReview);
    const customerView = await viewAs('CUSTOMER', published);
    expect(customerView.customerRating).toEqual(published.customerRating);
  });

  it('someone without a role sees nothing unpublished', async () => {
    const view = await viewAs(undefined);
    expect(view.providerReview).toBeNull();
    expect(view.customerRating).toBeNull();
  });

  it('lists are filtered row by row', async () => {
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 'u1', role: 'PROVIDER' } }),
      }),
    };
    const list = (await lastValueFrom(
      new OrderViewInterceptor().intercept(context as never, {
        handle: () => of([order]),
      }),
    ))!;
    expect(
      (list as Array<Record<string, unknown>>)[0].providerReview,
    ).toBeNull();
  });
});
