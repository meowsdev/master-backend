import { incomeTotals } from '../partner-wallet/partner-income';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { OrderStatus, Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import {
  CreatePartnerReviewDto,
  UpdatePartnerReviewDto,
} from './dto/partner-review.dto';
import { ratingsFromPartners, reviewsFromClients } from './received-reviews';
import {
  PUBLISHED,
  ReviewPublishingService,
  assertReviewOpen,
  recomputePartnerRating,
} from './review-publishing';
import { assertClientExists } from '../../common/load-profile';

@Injectable()
export class PartnerReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publishing: ReviewPublishingService,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  async create(data: CreatePartnerReviewDto, userId?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: data.orderId },
    });
    if (!order) throw new BadRequestException('Order not found');

    // Only the order's own client reviews it, and only once the work is done.
    if (userId) {
      const orderClient = await this.prisma.clientProfile.findUnique({
        where: { id: order.clientId },
        select: { userId: true },
      });
      if (orderClient?.userId !== userId)
        throw new ForbiddenException(
          'Only the client of this order can review it',
        );
    }

    const partnerId = data.partnerId || order.partnerId;
    let clientId = data.clientId || order.clientId;

    if (!clientId && userId) {
      const client = await this.prisma.clientProfile.findUnique({
        where: { userId },
        select: { id: true },
      });
      if (client) {
        clientId = client.id;
      }
    }

    if (!partnerId) {
      throw new BadRequestException('Partner ID is required');
    }
    if (!clientId) {
      throw new BadRequestException('Client ID is required');
    }

    await this.assertPartner(partnerId);
    await this.assertClient(clientId);

    // Blind until both sides reviewed or the 72 hours are over (review-publishing.ts): saved unpublished, counted
    // nowhere public yet, and a low review closes the chat only when it is published. One review per order.
    assertReviewOpen(order);
    const existing = await this.prisma.partnerReview.findUnique({
      where: { orderId: data.orderId },
      select: { id: true },
    });
    if (existing)
      throw new ConflictException('This order was already reviewed');

    const isPositive = data.clientRating >= 4;
    // Public once published; an admin can hide one (setVisibility).
    const review = await this.prisma.partnerReview
      .create({
        data: {
          orderId: data.orderId,
          partnerId,
          clientId,
          clientRating: data.clientRating,
          partnerRating: data.partnerRating,
          reviewComment: data.reviewComment,
          isPublic: true,
          moderationStatus: 'APPROVED',
          continueWithPartner: isPositive
            ? (data.continueWithPartner ?? true)
            : false,
        },
        include: this.includeRelations(),
      })
      .catch((error: unknown) => {
        // Two taps at once: the second finds the first one's review.
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )
          throw new ConflictException('This order was already reviewed');
        throw error;
      });
    await this.publishing.publishIfBoth(data.orderId);
    void this.notifier?.notifyOrder(data.orderId, {
      to: ['PARTNER', 'SPECIALIST', 'COUNSELOR'],
      text: 'The client left a review',
      body: 'The reviews become visible once both sides have given one, or after 72 hours.',
    });
    return review;
  }

  /**
   * Admin: show or hide one review everywhere clients see reviews (service pages, the partner's rating). Hiding
   * takes it out of the partner's average; showing it again puts it back.
   */
  async setVisibility(id: string, isPublic: boolean) {
    await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      const review = await tx.partnerReview.update({
        where: { id },
        data: {
          isPublic,
          ...(isPublic ? { moderationStatus: 'APPROVED' as const } : {}),
        },
        select: { id: true, isPublic: true, partnerId: true },
      });
      await recomputePartnerRating(tx, review.partnerId);
      return { id: review.id, isPublic: review.isPublic };
    });
  }

  /**
   * The signed-in person's own reviews for their profile: the average shown next to their name and the latest
   * reviews with who wrote them. A client gets what partners said about them; a partner or specialist gets
   * what clients said about their orders.
   */
  async receivedBy(user: { id: string; role: string }) {
    const empty = {
      rating: 0,
      count: 0,
      reviews: [],
      completedOrders: 0,
      totalAmount: 0,
    };

    if (user.role === UserRole.CLIENT) {
      const profile = await this.prisma.clientProfile.findUnique({
        where: { userId: user.id },
        select: { id: true, rating: true },
      });
      if (!profile) return empty;
      const [count, reviews, orders] = await Promise.all([
        this.prisma.clientRating.count({
          where: { clientId: profile.id, ...PUBLISHED },
        }),
        ratingsFromPartners(this.prisma, {
          clientId: profile.id,
          ...PUBLISHED,
        }),
        this.completedTotals({ clientId: profile.id }),
      ]);
      // A client's amount is what they spent: the full bill of every completed order.
      return {
        rating: Number(profile.rating),
        count,
        reviews,
        completedOrders: orders.count,
        totalAmount: orders.billed,
      };
    }

    if (user.role === UserRole.PARTNER) {
      const profile = await this.prisma.partnerProfile.findUnique({
        where: { userId: user.id },
        select: { id: true, rating: true },
      });
      if (!profile) return empty;
      const [count, reviews, income] = await Promise.all([
        this.prisma.partnerReview.count({
          where: { partnerId: profile.id, ...PUBLISHED },
        }),
        reviewsFromClients(this.prisma, {
          partnerId: profile.id,
          ...PUBLISHED,
        }),
        incomeTotals(this.prisma, { partnerId: profile.id }),
      ]);
      // A partner's amount is their income, the same as their earnings page (partner-income.ts).
      return {
        rating: Number(profile.rating),
        count,
        reviews,
        completedOrders: income.completedOrders,
        totalAmount: income.income,
      };
    }

    if (user.role === UserRole.SPECIALIST) {
      // A specialist has no stored average, so it is worked out from the reviews of the orders they did.
      const where = {
        order: { specialist: { userId: user.id } },
        ...PUBLISHED,
      };
      const [summary, reviews, income] = await Promise.all([
        this.prisma.partnerReview.aggregate({
          where,
          _avg: { clientRating: true },
          _count: true,
        }),
        reviewsFromClients(this.prisma, where),
        incomeTotals(this.prisma, { specialist: { userId: user.id } }),
      ]);
      return {
        rating: Number((summary._avg.clientRating ?? 0).toFixed(2)),
        count: summary._count,
        reviews,
        completedOrders: income.completedOrders,
        // The work they did, as income (partner-income.ts: after parts and commission; the partner pays them from it).
        totalAmount: income.income,
      };
    }

    throw new ForbiddenException(
      'Only clients, partners and specialists have reviews',
    );
  }

  /** How many matching orders were completed, their bills added up, and the platform's commission on them. */
  private async completedTotals(where: Prisma.OrderWhereInput) {
    const result = await this.prisma.order.aggregate({
      where: { ...where, orderStatus: OrderStatus.COMPLETED },
      _count: true,
      _sum: { totalPrice: true, adminCommission: true },
    });
    return {
      count: result._count,
      billed: Number(result._sum.totalPrice ?? 0),
      commission: Number(result._sum.adminCommission ?? 0),
    };
  }

  findAll() {
    return this.prisma.partnerReview.findMany({
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  findByPartner(partnerId: string) {
    return this.prisma.partnerReview.findMany({
      where: { partnerId },
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  findByClient(clientId: string) {
    return this.prisma.partnerReview.findMany({
      where: { clientId },
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  async findOne(id: string) {
    const review = await this.prisma.partnerReview.findUnique({
      where: { id },
      include: this.includeRelations(),
    });
    if (!review) throw new NotFoundException('Partner review not found');
    return review;
  }

  async update(id: string, data: UpdatePartnerReviewDto) {
    await this.findOne(id);
    return this.prisma.partnerReview.update({
      where: { id },
      data,
      include: this.includeRelations(),
    });
  }

  async remove(id: string) {
    await this.findOne(id);
    await this.prisma.partnerReview.delete({ where: { id } });
    return { message: 'Partner review deleted successfully' };
  }

  /**
   * What a review answer carries about its order and people: names and pictures only. (It used to carry their whole
   * user rows, phone numbers and emails included.)
   */
  private includeRelations() {
    const person = {
      select: { id: true, name: true, username: true, profilePhoto: true },
    };
    return {
      order: {
        select: {
          id: true,
          referenceCode: true,
          orderStatus: true,
          completedAt: true,
        },
      },
      partner: { select: { id: true, companyName: true, user: person } },
      client: { select: { id: true, user: person } },
    };
  }

  private async assertOrder(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new BadRequestException('Order not found');
  }

  private async assertPartner(partnerId: string) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { id: partnerId },
    });
    if (!partner) throw new BadRequestException('Partner profile not found');
  }

  private assertClient(clientId: string) {
    return assertClientExists(this.prisma, clientId);
  }
}
