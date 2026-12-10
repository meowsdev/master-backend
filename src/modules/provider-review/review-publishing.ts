import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ORDER_EVERYONE,
  OrderNotifierService,
} from '../notifications/order-notifier.service';

/*
 * Double-blind order reviews. After an order completes, the customer reviews the provider side (ProviderReview) and
 * the provider or technician rates the customer (CustomerRating). Neither sees the other's until both are published:
 * when both are given, or REVIEW_WINDOW_MS after completion (whatever exists then). Publishing closes the order for
 * reviews, and only then does a review count anywhere public (averages, service pages, profiles, level, ranking) and
 * does a low review close the customer's chat with that provider.
 */

/** How long both sides have to review after completion. */
export const REVIEW_WINDOW_MS = 72 * 60 * 60 * 1000;

/** A review customers / the other side may see. Use in every public query. */
export const PUBLISHED = { publishedAt: { not: null } } as const;

/** A customer review below this many stars ends the customer's chat with the provider (when it is published). */
const POSITIVE_MIN_STARS = 4;

type ReviewWindowSource = {
  orderStatus: string;
  completedAt?: Date | null;
  reviewsPublishedAt?: Date | null;
};

/** When the review window closes, or null for an order that is not completed (or completed before this was stamped). */
export function reviewWindowEndsAt(order: {
  orderStatus?: string;
  completedAt?: Date | string | null;
}): Date | null {
  if (order.orderStatus !== OrderStatus.COMPLETED || !order.completedAt)
    return null;
  return new Date(new Date(order.completedAt).getTime() + REVIEW_WINDOW_MS);
}

/** A review can be written only on a completed order, within its window, before the reviews were published. */
export function assertReviewOpen(order: ReviewWindowSource, now = new Date()) {
  if (order.orderStatus !== OrderStatus.COMPLETED)
    throw new BadRequestException(
      'An order can be reviewed after it is completed',
    );
  const endsAt = reviewWindowEndsAt(order);
  if (order.reviewsPublishedAt || !endsAt || now >= endsAt) {
    throw new BadRequestException('The review time for this order is over');
  }
}

/** The provider's stored rating: the average of their published, public, approved reviews (unchanged when none). */
export async function recomputeProviderRating(
  tx: Prisma.TransactionClient,
  providerId: string,
) {
  const agg = await tx.providerReview.aggregate({
    where: {
      providerId,
      isPublic: true,
      moderationStatus: 'APPROVED',
      status: 'ACTIVE',
      ...PUBLISHED,
    },
    _avg: { customerRating: true },
  });
  if (agg._avg.customerRating !== null) {
    await tx.providerProfile.update({
      where: { id: providerId },
      data: { rating: Number(agg._avg.customerRating.toFixed(2)) },
    });
  }
}

/** The customer's stored rating: the average of the published ratings providers gave them (unchanged when none). */
async function recomputeCustomerRating(
  tx: Prisma.TransactionClient,
  customerId: string,
) {
  const { _avg } = await tx.customerRating.aggregate({
    where: { customerId, ...PUBLISHED },
    _avg: { rating: true },
  });
  if (_avg.rating !== null) {
    await tx.customerProfile.update({
      where: { id: customerId },
      data: { rating: Number(_avg.rating.toFixed(2)) },
    });
  }
}

@Injectable()
export class ReviewPublishingService {
  private readonly logger = new Logger(ReviewPublishingService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /** After one side reviewed: publish at once when the other side already has. */
  async publishIfBoth(orderId: string) {
    const [review, rating] = await Promise.all([
      this.prisma.providerReview.count({ where: { orderId } }),
      this.prisma.customerRating.count({ where: { orderId } }),
    ]);
    if (review > 0 && rating > 0) await this.publish(orderId);
  }

  /**
   * Publish the order's reviews (both, one or none) and close it for reviews. Claimed first, so a double tap, the
   * clock and two servers publish it once. Returns false when it was already published.
   */
  async publish(orderId: string, now = new Date()): Promise<boolean> {
    return this.prisma
      .$transaction(async (tx) => {
        const claimed = await tx.order.updateMany({
          where: { id: orderId, reviewsPublishedAt: null },
          data: { reviewsPublishedAt: now },
        });
        if (claimed.count === 0) return false;

        await tx.providerReview.updateMany({
          where: { orderId, publishedAt: null },
          data: { publishedAt: now },
        });
        await tx.customerRating.updateMany({
          where: { orderId, publishedAt: null },
          data: { publishedAt: now },
        });

        const [review, rating] = await Promise.all([
          tx.providerReview.findUnique({
            where: { orderId },
            select: {
              providerId: true,
              customerId: true,
              customerRating: true,
            },
          }),
          tx.customerRating.findUnique({
            where: { orderId },
            select: { customerId: true },
          }),
        ]);
        if (review) {
          await recomputeProviderRating(tx, review.providerId);
          if (review.customerRating < POSITIVE_MIN_STARS)
            await this.endChatAfterLowReview(
              tx,
              review.providerId,
              review.customerId,
            );
        }
        if (rating) await recomputeCustomerRating(tx, rating.customerId);
        return true;
      })
      .then((published) => {
        // Owner, 2026-12-10: the people on the order hear that the reviews are now visible to both sides.
        if (published)
          void this.notifier?.notifyOrder(orderId, {
            to: ORDER_EVERYONE,
            text: 'রিভিউ প্রকাশিত হয়েছে',
            body: 'দুই পক্ষই এখন রিভিউ দেখতে পারবেন।',
          });
        return published;
      });
  }

  /** A low review, now public: the customer's chat with this provider closes and they leave the provider's retention. */
  private async endChatAfterLowReview(
    tx: Prisma.TransactionClient,
    providerId: string,
    customerId: string,
  ) {
    await tx.activeChatSlot.updateMany({
      where: { providerId, customerId, status: { in: ['ACTIVE', 'PAUSED'] } },
      data: { status: 'CLOSED' },
    });
    await tx.customerRetention.updateMany({
      where: { providerId, customerId },
      data: {
        isChatActive: false,
        removedReason: 'Auto-removed due to negative review (Rating <= 3)',
      },
    });
  }

  /** The clock: orders whose 72 hours are over get their reviews published (or are simply closed with none). */
  async publishDue(now = new Date()) {
    const due = await this.prisma.order.findMany({
      where: {
        orderStatus: OrderStatus.COMPLETED,
        reviewsPublishedAt: null,
        completedAt: { lte: new Date(now.getTime() - REVIEW_WINDOW_MS) },
      },
      select: { id: true },
      take: 200,
    });
    let published = 0;
    for (const order of due) {
      try {
        if (await this.publish(order.id, now)) published += 1;
      } catch (error) {
        // One order failing waits for the next tick; the others go on.
        this.logger.error(
          `Publishing reviews of order ${order.id} failed`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    return published;
  }
}
