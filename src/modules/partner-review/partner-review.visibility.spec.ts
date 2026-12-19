import { PartnerReviewService } from './partner-review.service';

/** One order of partner pp-1 by client cp-1, completed an hour ago, and a transaction that records every write. */
function build(orderExtra: Record<string, unknown> = {}) {
  const tx = {
    orderReview: {
      update: jest
        .fn()
        .mockResolvedValue({ id: 'r1', isPublic: false, partnerId: 'pp-1' }),
      aggregate: jest.fn().mockResolvedValue({ _avg: { rating: 3.5 } }),
    },
    partnerProfile: { update: jest.fn() },
  };
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'o1',
        partnerId: 'pp-1',
        clientId: 'cp-1',
        orderStatus: 'COMPLETED',
        completedAt: new Date(Date.now() - 60 * 60 * 1000),
        reviewsPublishedAt: null,
        ...orderExtra,
      }),
    },
    partnerProfile: { findUnique: jest.fn().mockResolvedValue({ id: 'pp-1' }) },
    clientProfile: { findUnique: jest.fn().mockResolvedValue({ id: 'cp-1' }) },
    orderReview: {
      findUnique: jest.fn().mockResolvedValue({ id: 'r1' }),
      findFirst: jest.fn().mockResolvedValue({ id: 'r1' }),
      create: jest.fn().mockResolvedValue({ id: 'r1' }),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const publishing = { publishIfBoth: jest.fn() };
  return {
    service: new PartnerReviewService(prisma as never, publishing as never),
    tx,
    prisma,
    publishing,
  };
}

describe('a new review is blind until published', () => {
  const review = {
    orderId: 'o1',
    partnerId: 'pp-1',
    clientId: 'cp-1',
    clientRating: 2,
  };

  it('saves it unpublished, counts it nowhere yet, then publishes if the partner side already rated', async () => {
    const { service, prisma, tx, publishing } = build();
    prisma.orderReview.findUnique.mockResolvedValue(null);
    await service.create(review);
    // The form still sends `clientRating`; the column it lands in is this table's `rating`.
    expect(prisma.orderReview.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          side: 'OF_PARTNER',
          rating: 2,
          isPublic: true,
          moderationStatus: 'APPROVED',
          continueWithPartner: false,
        }),
      }),
    );
    // No rating update and no chat closing until it is published.
    expect(tx.partnerProfile.update).not.toHaveBeenCalled();
    expect(publishing.publishIfBoth).toHaveBeenCalledWith('o1');
  });

  it('takes one review per order', async () => {
    const { service, prisma } = build();
    await expect(service.create(review)).rejects.toThrow('already reviewed');
    expect(prisma.orderReview.create).not.toHaveBeenCalled();
  });

  it('refuses after the 72 hours', async () => {
    const { service, prisma } = build({
      completedAt: new Date(Date.now() - 73 * 60 * 60 * 1000),
    });
    prisma.orderReview.findUnique.mockResolvedValue(null);
    await expect(service.create(review)).rejects.toThrow(
      'review time for this order is over',
    );
  });
});

describe('an admin hiding or showing a review', () => {
  it('hides it and works the partner rating out again without it', async () => {
    const { service, tx } = build();
    await expect(service.setVisibility('r1', false)).resolves.toEqual({
      id: 'r1',
      isPublic: false,
    });
    expect(tx.orderReview.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: { isPublic: false },
      }),
    );
    expect(tx.partnerProfile.update).toHaveBeenCalled();
  });

  it('shows it again as approved', async () => {
    const { service, tx } = build();
    tx.orderReview.update.mockResolvedValue({
      id: 'r1',
      isPublic: true,
      partnerId: 'pp-1',
    });
    await service.setVisibility('r1', true);
    expect(tx.orderReview.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { isPublic: true, moderationStatus: 'APPROVED' },
      }),
    );
  });
});
