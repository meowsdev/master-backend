import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertNoPhoneNumber } from '../../common/contact-privacy';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { RateCustomerDto } from './dto/rate-customer.dto';
import {
  ReviewPublishingService,
  assertReviewOpen,
} from '../provider-review/review-publishing';
import { isWorkingPartner } from '../../common/order-party';

@Injectable()
export class CustomerRatingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publishing: ReviewPublishingService,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /** Only the provider (or technician) who handled the order may read or write its customer rating. */
  private async loadOrderForHandler(orderId: string, actorId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderStatus: true,
        completedAt: true,
        reviewsPublishedAt: true,
        customerId: true,
        provider: { select: { userId: true } },
        technician: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const isHandler =
      isWorkingPartner(order, { id: actorId });
    if (!isHandler)
      throw new ForbiddenException(
        'Only the provider handling this order can rate its customer',
      );
    return order;
  }

  /**
   * The provider side rates the customer once per order: whoever of the provider and the technician goes first.
   * The other one sees it already done, and by whom.
   */
  async find(orderId: string, actorId: string) {
    await this.loadOrderForHandler(orderId, actorId);
    const rating = await this.prisma.customerRating.findUnique({
      where: { orderId },
    });
    if (!rating) return null;
    const rater = await this.prisma.user.findUnique({
      where: { id: rating.ratedById },
      select: { name: true, username: true, role: true },
    });
    return {
      ...rating,
      ratedBy: {
        name: rater?.name ?? (rater?.username ? `@${rater.username}` : null),
        role: rater?.role ?? null,
        isMe: rating.ratedById === actorId,
      },
    };
  }

  async rate(orderId: string, dto: RateCustomerDto, actorId: string) {
    const order = await this.loadOrderForHandler(orderId, actorId);
    // Blind until both sides reviewed or the 72 hours are over (review-publishing.ts).
    assertReviewOpen(order);
    // The customer and staff both see this text on the order, so the same no-phone-number rule applies.
    assertNoPhoneNumber(dto.comment);

    try {
      // Saved unpublished: the customer sees it, and it counts in their average, only once published.
      const created = await this.prisma.customerRating.create({
        data: {
          orderId,
          customerId: order.customerId,
          ratedById: actorId,
          rating: dto.rating,
          comment: dto.comment?.trim() || null,
        },
      });
      await this.publishing.publishIfBoth(orderId);
      void this.notifier?.notifyOrder(orderId, {
        to: ['CUSTOMER'],
        text: 'আপনাকে রেটিং দেওয়া হয়েছে',
        body: 'দুই পক্ষ রিভিউ দিলে, বা ৭২ ঘণ্টা পরে, রিভিউ দেখা যাবে।',
      });
      return created;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        // The provider and the technician share one rating per order: the other one may have sent it first.
        throw new ConflictException(
          'This customer was already rated for this order',
        );
      }
      throw error;
    }
  }
}
