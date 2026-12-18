import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, ReviewSide } from '@prisma/client';
import { assertNoPhoneNumber } from '../../common/contact-privacy';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { RateClientDto } from './dto/rate-client.dto';
import {
  ReviewPublishingService,
  assertReviewOpen,
} from '../partner-review/review-publishing';
import { isWorkingPartner } from '../../common/order-party';

@Injectable()
export class ClientRatingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publishing: ReviewPublishingService,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /** Only the partner (or specialist) who handled the order may read or write its client rating. */
  private async loadOrderForHandler(orderId: string, actorId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderStatus: true,
        completedAt: true,
        reviewsPublishedAt: true,
        clientId: true,
        partner: { select: { userId: true } },
        specialist: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const isHandler =
      isWorkingPartner(order, { id: actorId });
    if (!isHandler)
      throw new ForbiddenException(
        'Only the partner handling this order can rate its client',
      );
    return order;
  }

  /**
   * The partner side rates the client once per order: whoever of the partner and the specialist goes first.
   * The other one sees it already done, and by whom.
   */
  async find(orderId: string, actorId: string) {
    await this.loadOrderForHandler(orderId, actorId);
    // Only the columns this rating ever had: the row it shares a table with carries the client review's as well.
    const rating = await this.prisma.orderReview.findUnique({
      where: { orderId_side: { orderId, side: ReviewSide.OF_CLIENT } },
      select: {
        id: true,
        orderId: true,
        clientId: true,
        ratedById: true,
        rating: true,
        comment: true,
        createdAt: true,
        publishedAt: true,
      },
    });
    if (!rating?.ratedById) return null;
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

  async rate(orderId: string, dto: RateClientDto, actorId: string) {
    const order = await this.loadOrderForHandler(orderId, actorId);
    // Blind until both sides reviewed or the 72 hours are over (review-publishing.ts).
    assertReviewOpen(order);
    // The client and staff both see this text on the order, so the same no-phone-number rule applies.
    assertNoPhoneNumber(dto.comment);

    try {
      // Saved unpublished: the client sees it, and it counts in their average, only once published.
      const created = await this.prisma.orderReview.create({
        data: {
          orderId,
          side: ReviewSide.OF_CLIENT,
          clientId: order.clientId,
          ratedById: actorId,
          rating: dto.rating,
          comment: dto.comment?.trim() || null,
        },
        select: {
          id: true,
          orderId: true,
          clientId: true,
          ratedById: true,
          rating: true,
          comment: true,
          createdAt: true,
          publishedAt: true,
        },
      });
      await this.publishing.publishIfBoth(orderId);
      void this.notifier?.notifyOrder(orderId, {
        to: ['CLIENT'],
        text: 'You have been rated',
        body: 'The reviews become visible once both sides have given one, or after 72 hours.',
      });
      return created;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        // The partner and the specialist share one rating per order: the other one may have sent it first.
        throw new ConflictException(
          'This client was already rated for this order',
        );
      }
      throw error;
    }
  }
}
