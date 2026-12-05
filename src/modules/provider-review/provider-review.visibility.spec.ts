import { ProviderReviewService } from './provider-review.service';

/** One order of provider pp-1 by customer cp-1, completed an hour ago, and a transaction that records every write. */
function build(orderExtra: Record<string, unknown> = {}) {
  const tx = {
    providerReview: {
      update: jest.fn().mockResolvedValue({ id: 'r1', isPublic: false, providerId: 'pp-1' }),
      aggregate: jest.fn().mockResolvedValue({ _avg: { customerRating: 3.5 } }),
    },
    providerProfile: { update: jest.fn() },
  };
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'o1',
        providerId: 'pp-1',
        customerId: 'cp-1',
        orderStatus: 'COMPLETED',
        completedAt: new Date(Date.now() - 60 * 60 * 1000),
        reviewsPublishedAt: null,
        ...orderExtra,
      }),
    },
    providerProfile: { findUnique: jest.fn().mockResolvedValue({ id: 'pp-1' }) },
    customerProfile: { findUnique: jest.fn().mockResolvedValue({ id: 'cp-1' }) },
    providerReview: {
      findUnique: jest.fn().mockResolvedValue({ id: 'r1' }),
      create: jest.fn().mockResolvedValue({ id: 'r1' }),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const publishing = { publishIfBoth: jest.fn() };
  return { service: new ProviderReviewService(prisma as never, publishing as never), tx, prisma, publishing };
}

describe('a new review is blind until published', () => {
  const review = { orderId: 'o1', providerId: 'pp-1', customerId: 'cp-1', customerRating: 2 };

  it('saves it unpublished, counts it nowhere yet, then publishes if the provider side already rated', async () => {
    const { service, prisma, tx, publishing } = build();
    prisma.providerReview.findUnique.mockResolvedValue(null);
    await service.create(review);
    expect(prisma.providerReview.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ customerRating: 2, isPublic: true, moderationStatus: 'APPROVED', continueWithProvider: false }) }),
    );
    // No rating update and no chat closing until it is published.
    expect(tx.providerProfile.update).not.toHaveBeenCalled();
    expect(publishing.publishIfBoth).toHaveBeenCalledWith('o1');
  });

  it('takes one review per order', async () => {
    const { service, prisma } = build();
    await expect(service.create(review)).rejects.toThrow('already reviewed');
    expect(prisma.providerReview.create).not.toHaveBeenCalled();
  });

  it('refuses after the 72 hours', async () => {
    const { service, prisma } = build({ completedAt: new Date(Date.now() - 73 * 60 * 60 * 1000) });
    prisma.providerReview.findUnique.mockResolvedValue(null);
    await expect(service.create(review)).rejects.toThrow('review time for this order is over');
  });
});

describe('an admin hiding or showing a review', () => {
  it('hides it and works the provider rating out again without it', async () => {
    const { service, tx } = build();
    await expect(service.setVisibility('r1', false)).resolves.toEqual({
      id: 'r1',
      isPublic: false,
    });
    expect(tx.providerReview.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: { isPublic: false },
      }),
    );
    expect(tx.providerProfile.update).toHaveBeenCalled();
  });

  it('shows it again as approved', async () => {
    const { service, tx } = build();
    tx.providerReview.update.mockResolvedValue({
      id: 'r1',
      isPublic: true,
      providerId: 'pp-1',
    });
    await service.setVisibility('r1', true);
    expect(tx.providerReview.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { isPublic: true, moderationStatus: 'APPROVED' },
      }),
    );
  });
});
