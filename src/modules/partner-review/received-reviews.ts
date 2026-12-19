import { Prisma, ReviewSide } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/** How many of the latest reviews a profile lists. */
export const REVIEWS_SHOWN = 20;

/** One review as a profile lists it: the order, the stars, what was written and who wrote it. */
export interface ReceivedReview {
  /** The review itself (client reviews only; ratings partners gave a client have none). */
  reviewId?: string;
  /** Whether clients see it (an admin can hide a client review). */
  isPublic?: boolean;
  orderId: string;
  referenceCode: string;
  rating: number;
  comment: string | null;
  createdAt: Date;
  fromName: string | null;
}

/** Reviews clients left on completed orders (about the partner and the specialist who did the work), newest first. */
export async function reviewsFromClients(
  prisma: PrismaService,
  where: Prisma.OrderReviewWhereInput,
): Promise<ReceivedReview[]> {
  const rows = await prisma.orderReview.findMany({
    // Callers outside staff screens add PUBLISHED: a review stays hidden until both sides reviewed or 72 hours passed.
    where: { ...where, side: ReviewSide.OF_PARTNER },
    orderBy: { createdAt: 'desc' },
    take: REVIEWS_SHOWN,
    select: {
      id: true,
      isPublic: true,
      orderId: true,
      rating: true,
      comment: true,
      createdAt: true,
      order: { select: { referenceCode: true } },
      client: { select: { user: { select: { name: true, username: true } } } },
    },
  });
  return rows.map((row) => ({
    reviewId: row.id,
    isPublic: row.isPublic,
    orderId: row.orderId,
    referenceCode: row.order.referenceCode,
    rating: row.rating,
    comment: row.comment,
    createdAt: row.createdAt,
    fromName: row.client.user.name || row.client.user.username,
  }));
}

/** Ratings partners and specialists gave a client after their orders, newest first. */
export async function ratingsFromPartners(
  prisma: PrismaService,
  where: Prisma.OrderReviewWhereInput,
): Promise<ReceivedReview[]> {
  const rows = await prisma.orderReview.findMany({
    where: { ...where, side: ReviewSide.OF_CLIENT },
    orderBy: { createdAt: 'desc' },
    take: REVIEWS_SHOWN,
    select: {
      orderId: true,
      rating: true,
      comment: true,
      createdAt: true,
      order: {
        select: {
          referenceCode: true,
          partner: {
            select: {
              companyName: true,
              user: { select: { name: true, username: true } },
            },
          },
        },
      },
    },
  });
  return rows.map((row) => ({
    orderId: row.orderId,
    referenceCode: row.order.referenceCode,
    rating: row.rating,
    comment: row.comment,
    createdAt: row.createdAt,
    fromName:
      row.order.partner.companyName ||
      row.order.partner.user.name ||
      row.order.partner.user.username,
  }));
}
