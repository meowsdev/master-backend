import { incomeTotals } from '../provider-wallet/provider-income';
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
  CreateProviderReviewDto,
  UpdateProviderReviewDto,
} from './dto/provider-review.dto';
import { ratingsFromProviders, reviewsFromCustomers } from './received-reviews';
import {
  PUBLISHED,
  ReviewPublishingService,
  assertReviewOpen,
  recomputeProviderRating,
} from './review-publishing';

@Injectable()
export class ProviderReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly publishing: ReviewPublishingService,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  async create(data: CreateProviderReviewDto, userId?: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: data.orderId },
    });
    if (!order) throw new BadRequestException('Order not found');

    // Only the order's own customer reviews it, and only once the work is done.
    if (userId) {
      const orderCustomer = await this.prisma.customerProfile.findUnique({
        where: { id: order.customerId },
        select: { userId: true },
      });
      if (orderCustomer?.userId !== userId)
        throw new ForbiddenException(
          'Only the customer of this order can review it',
        );
    }

    const providerId = data.providerId || order.providerId;
    let customerId = data.customerId || order.customerId;

    if (!customerId && userId) {
      const customer = await this.prisma.customerProfile.findUnique({
        where: { userId },
        select: { id: true },
      });
      if (customer) {
        customerId = customer.id;
      }
    }

    if (!providerId) {
      throw new BadRequestException('Provider ID is required');
    }
    if (!customerId) {
      throw new BadRequestException('Customer ID is required');
    }

    await this.assertProvider(providerId);
    await this.assertCustomer(customerId);

    // Blind until both sides reviewed or the 72 hours are over (review-publishing.ts): saved unpublished, counted
    // nowhere public yet, and a low review closes the chat only when it is published. One review per order.
    assertReviewOpen(order);
    const existing = await this.prisma.providerReview.findUnique({
      where: { orderId: data.orderId },
      select: { id: true },
    });
    if (existing)
      throw new ConflictException('This order was already reviewed');

    const isPositive = data.customerRating >= 4;
    // Public once published; an admin can hide one (setVisibility).
    const review = await this.prisma.providerReview
      .create({
        data: {
          orderId: data.orderId,
          providerId,
          customerId,
          customerRating: data.customerRating,
          providerRating: data.providerRating,
          reviewComment: data.reviewComment,
          isPublic: true,
          moderationStatus: 'APPROVED',
          continueWithProvider: isPositive
            ? (data.continueWithProvider ?? true)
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
      to: ['PROVIDER', 'TECHNICIAN', 'COUNSELOR'],
      text: 'কাস্টমার রিভিউ দিয়েছেন',
      body: 'দুই পক্ষ রিভিউ দিলে, বা ৭২ ঘণ্টা পরে, রিভিউ দেখা যাবে।',
    });
    return review;
  }

  /**
   * Admin: show or hide one review everywhere customers see reviews (service pages, the provider's rating). Hiding
   * takes it out of the provider's average; showing it again puts it back.
   */
  async setVisibility(id: string, isPublic: boolean) {
    await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      const review = await tx.providerReview.update({
        where: { id },
        data: {
          isPublic,
          ...(isPublic ? { moderationStatus: 'APPROVED' as const } : {}),
        },
        select: { id: true, isPublic: true, providerId: true },
      });
      await recomputeProviderRating(tx, review.providerId);
      return { id: review.id, isPublic: review.isPublic };
    });
  }

  /**
   * The signed-in person's own reviews for their profile: the average shown next to their name and the latest
   * reviews with who wrote them. A customer gets what providers said about them; a provider or technician gets
   * what customers said about their orders.
   */
  async receivedBy(user: { id: string; role: string }) {
    const empty = {
      rating: 0,
      count: 0,
      reviews: [],
      completedOrders: 0,
      totalAmount: 0,
    };

    if (user.role === UserRole.CUSTOMER) {
      const profile = await this.prisma.customerProfile.findUnique({
        where: { userId: user.id },
        select: { id: true, rating: true },
      });
      if (!profile) return empty;
      const [count, reviews, orders] = await Promise.all([
        this.prisma.customerRating.count({
          where: { customerId: profile.id, ...PUBLISHED },
        }),
        ratingsFromProviders(this.prisma, {
          customerId: profile.id,
          ...PUBLISHED,
        }),
        this.completedTotals({ customerId: profile.id }),
      ]);
      // A customer's amount is what they spent: the full bill of every completed order.
      return {
        rating: Number(profile.rating),
        count,
        reviews,
        completedOrders: orders.count,
        totalAmount: orders.billed,
      };
    }

    if (user.role === UserRole.PROVIDER) {
      const profile = await this.prisma.providerProfile.findUnique({
        where: { userId: user.id },
        select: { id: true, rating: true },
      });
      if (!profile) return empty;
      const [count, reviews, income] = await Promise.all([
        this.prisma.providerReview.count({
          where: { providerId: profile.id, ...PUBLISHED },
        }),
        reviewsFromCustomers(this.prisma, {
          providerId: profile.id,
          ...PUBLISHED,
        }),
        incomeTotals(this.prisma, { providerId: profile.id }),
      ]);
      // A provider's amount is their income, the same as their earnings page (provider-income.ts).
      return {
        rating: Number(profile.rating),
        count,
        reviews,
        completedOrders: income.completedOrders,
        totalAmount: income.income,
      };
    }

    if (user.role === UserRole.TECHNICIAN) {
      // A technician has no stored average, so it is worked out from the reviews of the orders they did.
      const where = {
        order: { technician: { userId: user.id } },
        ...PUBLISHED,
      };
      const [summary, reviews, income] = await Promise.all([
        this.prisma.providerReview.aggregate({
          where,
          _avg: { customerRating: true },
          _count: true,
        }),
        reviewsFromCustomers(this.prisma, where),
        incomeTotals(this.prisma, { technician: { userId: user.id } }),
      ]);
      return {
        rating: Number((summary._avg.customerRating ?? 0).toFixed(2)),
        count: summary._count,
        reviews,
        completedOrders: income.completedOrders,
        // The work they did, as income (provider-income.ts: after parts and commission; the provider pays them from it).
        totalAmount: income.income,
      };
    }

    throw new ForbiddenException(
      'Only customers, providers and technicians have reviews',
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
    return this.prisma.providerReview.findMany({
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  findByProvider(providerId: string) {
    return this.prisma.providerReview.findMany({
      where: { providerId },
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  findByCustomer(customerId: string) {
    return this.prisma.providerReview.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  async findOne(id: string) {
    const review = await this.prisma.providerReview.findUnique({
      where: { id },
      include: this.includeRelations(),
    });
    if (!review) throw new NotFoundException('Provider review not found');
    return review;
  }

  async update(id: string, data: UpdateProviderReviewDto) {
    await this.findOne(id);
    return this.prisma.providerReview.update({
      where: { id },
      data,
      include: this.includeRelations(),
    });
  }

  async remove(id: string) {
    await this.findOne(id);
    await this.prisma.providerReview.delete({ where: { id } });
    return { message: 'Provider review deleted successfully' };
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
      provider: { select: { id: true, companyName: true, user: person } },
      customer: { select: { id: true, user: person } },
    };
  }

  private async assertOrder(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new BadRequestException('Order not found');
  }

  private async assertProvider(providerId: string) {
    const provider = await this.prisma.providerProfile.findUnique({
      where: { id: providerId },
    });
    if (!provider) throw new BadRequestException('Provider profile not found');
  }

  private async assertCustomer(customerId: string) {
    const customer = await this.prisma.customerProfile.findUnique({
      where: { id: customerId },
    });
    if (!customer) throw new BadRequestException('Customer profile not found');
  }
}
