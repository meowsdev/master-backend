import { ForbiddenException } from '@nestjs/common';
import { PartnerReviewService } from './partner-review.service';

const reviewRow = {
  orderId: 'o-1',
  rating: 4,
  comment: 'Good work',
  createdAt: new Date('2026-11-01'),
  order: { referenceCode: 'A94K2B' },
  client: { user: { name: 'Rahim', username: null } },
};
const ratingRow = {
  orderId: 'o-2',
  rating: 5,
  comment: null,
  createdAt: new Date('2026-11-02'),
  order: {
    referenceCode: 'B12C3D',
    partner: { companyName: 'Ali Care', user: { name: 'Ali', username: null } },
  },
};

function build() {
  const prisma = {
    clientProfile: {
      findUnique: jest.fn().mockResolvedValue({ id: 'cp-1', rating: '4.50' }),
    },
    partnerProfile: {
      findUnique: jest.fn().mockResolvedValue({ id: 'pp-1', rating: '4.80' }),
    },
    // One table for both sides: which side a call means is in its `where`.
    orderReview: {
      count: jest.fn().mockResolvedValue(1),
      findMany: jest.fn(({ where }: { where: { side: string } }) =>
        Promise.resolve(where.side === 'OF_CLIENT' ? [ratingRow] : [reviewRow]),
      ),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _avg: { rating: 4 }, _count: 1 }),
    },
    // Three completed orders billed 3000 in all, 300 of it the platform's commission.
    order: {
      aggregate: jest.fn().mockResolvedValue({
        _count: 3,
        _sum: { totalPrice: '3000.00', adminCommission: '300.00' },
      }),
      // A partner's / specialist's income (partner-income.ts): two completed jobs and a paid cancel.
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'o1',
          orderStatus: 'COMPLETED',
          totalPrice: '1000.00',
          cancelPaidAmount: null,
          adminCommission: '400.00',
          tipAmount: '50.00',
        },
        {
          id: 'o2',
          orderStatus: 'COMPLETED',
          totalPrice: '2000.00',
          cancelPaidAmount: null,
          adminCommission: '200.00',
          tipAmount: '0',
        },
        {
          id: 'o3',
          orderStatus: 'CANCELLED',
          totalPrice: '900.00',
          cancelPaidAmount: '300.00',
          adminCommission: '30.00',
          tipAmount: '20.00',
        },
      ]),
    },
    orderExpenseClaim: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ orderId: 'o1', approvedTotal: '200.00' }]),
    },
  };
  return {
    service: new PartnerReviewService(prisma as never, {} as never),
    prisma,
  };
}

describe('PartnerReviewService.receivedBy', () => {
  it('gives a client what partners said about them', async () => {
    const { service, prisma } = build();
    const result = await service.receivedBy({ id: 'u-c', role: 'CLIENT' });
    expect(prisma.orderReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          side: 'OF_CLIENT',
          clientId: 'cp-1',
          publishedAt: { not: null },
        },
      }),
    );
    expect(prisma.order.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { clientId: 'cp-1', orderStatus: 'COMPLETED' },
      }),
    );
    expect(result).toEqual({
      rating: 4.5,
      count: 1,
      reviews: [
        {
          orderId: 'o-2',
          referenceCode: 'B12C3D',
          rating: 5,
          comment: null,
          createdAt: new Date('2026-11-02'),
          fromName: 'Ali Care',
        },
      ],
      completedOrders: 3,
      // What the client spent is the full bill.
      totalAmount: 3000,
    });
  });

  it("gives a partner the clients' reviews of their orders", async () => {
    const { service, prisma } = build();
    const result = await service.receivedBy({ id: 'u-p', role: 'PARTNER' });
    expect(prisma.orderReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          side: 'OF_PARTNER',
          partnerId: 'pp-1',
          publishedAt: { not: null },
        },
      }),
    );
    expect(result.rating).toBe(4.8);
    expect(result.reviews[0]).toMatchObject({
      rating: 4,
      comment: 'Good work',
      fromName: 'Rahim',
    });
    // The same income as the earnings page: o1 1000-200-400+50 = 450, o2 1800, o3 (paid cancel, no tip) 270.
    expect(result).toMatchObject({ completedOrders: 2, totalAmount: 2520 });
  });

  it('gives a specialist the reviews of the orders they did, with the average worked out', async () => {
    const { service, prisma } = build();
    const result = await service.receivedBy({ id: 'u-t', role: 'SPECIALIST' });
    expect(prisma.orderReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          side: 'OF_PARTNER',
          order: { specialist: { userId: 'u-t' } },
          publishedAt: { not: null },
        },
      }),
    );
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [{ specialist: { userId: 'u-t' } }, expect.anything()],
        }),
      }),
    );
    expect(result).toMatchObject({
      rating: 4,
      count: 1,
      completedOrders: 2,
      totalAmount: 2520,
    });
  });

  it('refuses staff accounts', async () => {
    await expect(
      build().service.receivedBy({ id: 'u-a', role: 'ADMIN' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
