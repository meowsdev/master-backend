import { Injectable, NotFoundException } from '@nestjs/common';
import { OrderStatus, Prisma, ReviewSide } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PUBLISHED } from '../partner-review/review-publishing';
import {
  DEFAULT_HOW_TO_ORDER,
  discountAmount,
  ownOrInherited,
  reviewerName,
  startingPrice,
  summarizeRatings,
} from './catalog-view';
import { CatalogLevel } from '@prisma/client';

const LIVE = { isActive: true, isDeleted: false } as const;
const VARIANT_SELECT = {
  id: true,
  name: true,
  nameBn: true,
  imageUrl: true,
  price: true,
  originalPrice: true,
  priceUnit: true,
  durationMin: true,
  // Digital options: the free revisions the client is buying, shown on the option before they order.
  freeRevisions: true,
} satisfies Prisma.ServiceVariantSelect;
/** Only reviews the platform shows publicly (published: both sides reviewed or 72 hours passed). */
const PUBLIC_REVIEW: Prisma.OrderReviewWhereInput = {
  side: ReviewSide.OF_PARTNER,
  ...PUBLISHED,
  isPublic: true,
  moderationStatus: 'APPROVED',
  status: 'ACTIVE',
};

/**
 * Read side of the four-level catalog for the client app (public, no login):
 * Category (level TOP_CATEGORY) -> Main service (level MAIN_SERVICE, one chat) -> Sub-service (Service) -> Variant.
 */
@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  /** Top bar: every live category that has at least one live main service. */
  async listGroups() {
    const groups = await this.prisma.serviceCategory.findMany({
      where: { ...LIVE, level: CatalogLevel.TOP_CATEGORY },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        nameBn: true,
        slug: true,
        iconUrl: true,
        // Which of the two tabs the chip belongs to (docs/digital-service.md). HOME for every chip that existed
        // before digital service, so the Home & Field tab lists exactly what it listed before.
        kind: true,
        _count: { select: { categories: { where: LIVE } } },
      },
    });
    return groups
      .filter((group) => group._count.categories > 0)
      .map(({ _count, ...group }) => ({
        ...group,
        mainServiceCount: _count.categories,
      }));
  }

  /** Left chat list: the main services, optionally of one category, with rating and "starts from". */
  async listMainServices(groupId?: string) {
    const categories = await this.prisma.serviceCategory.findMany({
      // `group: { is: LIVE }` already keeps the chips themselves out (a chip has no chip), and `level` says so.
      where: {
        ...LIVE,
        level: CatalogLevel.MAIN_SERVICE,
        ...(groupId ? { groupId } : {}),
        group: { is: LIVE },
      },
      // Category by category (the top bar's order), then the main services inside each.
      orderBy: [
        { group: { sortOrder: 'asc' } },
        { sortOrder: 'asc' },
        { name: 'asc' },
      ],
      select: {
        id: true,
        name: true,
        nameBn: true,
        slug: true,
        description: true,
        shortDescription: true,
        iconUrl: true,
        imageUrl: true,
        isPopular: true,
        // Which of the two tabs it belongs to (docs/digital-service.md); the web filters on it. Always HOME until
        // an admin makes a digital category, so this list reads exactly as it did before.
        kind: true,
        groupId: true,
        group: { select: { id: true, name: true, nameBn: true } },
        services: {
          // A package shows only while it has a published option.
          where: { ...LIVE, isCustom: false, variants: { some: LIVE } },
          select: {
            basePrice: true,
            variants: {
              where: LIVE,
              select: { price: true, originalPrice: true },
            },
          },
        },
      },
    });

    const stats = await this.categoryStats(
      categories.map((category) => category.id),
    );
    return categories.map(({ services, ...category }) => {
      const variants = services.flatMap((service) =>
        service.variants.length
          ? service.variants
          : [{ price: service.basePrice, originalPrice: null }],
      );
      return {
        ...category,
        subServiceCount: services.length,
        startsFrom: variants.length ? startingPrice(variants, 0).price : null,
        ...stats.get(category.id),
      };
    });
  }

  /** One main service's chat page: header numbers and its sub-service cards (the Custom card is drawn by the app). */
  async getMainService(id: string) {
    const category = await this.prisma.serviceCategory.findFirst({
      where: {
        ...LIVE,
        level: CatalogLevel.MAIN_SERVICE,
        OR: [{ id }, { slug: id }],
      },
      select: {
        id: true,
        name: true,
        nameBn: true,
        slug: true,
        description: true,
        iconUrl: true,
        imageUrl: true,
        groupId: true,
        group: { select: { id: true, name: true, nameBn: true } },
        // The main service's own Overview, FAQ, How to order and Details, shown when its chat is opened.
        included: true,
        excluded: true,
        details: true,
        howToOrder: true,
        faqs: {
          where: { isActive: true, serviceId: null },
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            question: true,
            questionBn: true,
            answer: true,
            answerBn: true,
          },
        },
        services: {
          // A package shows only while it has a published option.
          where: { ...LIVE, isCustom: false, variants: { some: LIVE } },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          select: {
            id: true,
            name: true,
            nameBn: true,
            description: true,
            imageUrl: true,
            basePrice: true,
            isPopular: true,
            variants: {
              where: LIVE,
              orderBy: [{ sortOrder: 'asc' }, { price: 'asc' }],
              select: VARIANT_SELECT,
            },
          },
        },
      },
    });
    if (!category) throw new NotFoundException('Service not found');

    const stats = await this.categoryStats([category.id]);
    const reviewsByService = await this.subServiceRatings(
      category.services.map((service) => service.id),
    );

    return {
      ...category,
      ...stats.get(category.id),
      howToOrder: category.howToOrder.length
        ? category.howToOrder
        : DEFAULT_HOW_TO_ORDER,
      services: category.services.map((service) => {
        const start = startingPrice(service.variants, service.basePrice);
        return {
          ...service,
          startsFrom: start.price,
          startsFromOriginal: start.originalPrice,
          discount: discountAmount(start.price, start.originalPrice),
          rating: reviewsByService.get(service.id) ?? {
            average: null,
            count: 0,
          },
        };
      }),
    };
  }

  /** Right-hand panel of one sub-service: variants, Overview, FAQ, How to order, Review and Details. */
  async getSubService(id: string) {
    const service = await this.prisma.service.findFirst({
      where: {
        id,
        ...LIVE,
        isCustom: false,
        category: { is: LIVE },
        variants: { some: LIVE },
      },
      select: {
        id: true,
        name: true,
        nameBn: true,
        description: true,
        imageUrl: true,
        basePrice: true,
        priceUnit: true,
        features: true,
        included: true,
        excluded: true,
        details: true,
        categoryId: true,
        variants: {
          where: LIVE,
          orderBy: [{ sortOrder: 'asc' }, { price: 'asc' }],
          select: VARIANT_SELECT,
        },
        faqs: {
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            question: true,
            questionBn: true,
            answer: true,
            answerBn: true,
          },
        },
        category: {
          select: {
            id: true,
            name: true,
            nameBn: true,
            included: true,
            excluded: true,
            details: true,
            description: true,
            howToOrder: true,
            faqs: {
              where: { isActive: true, serviceId: null },
              orderBy: { sortOrder: 'asc' },
              select: {
                id: true,
                question: true,
                questionBn: true,
                answer: true,
                answerBn: true,
              },
            },
          },
        },
      },
    });
    if (!service) throw new NotFoundException('Service not found');

    // Older sub-services may have no variant yet: their base price stands in as the single option.
    const variants = service.variants.length
      ? service.variants
      : [
          {
            id: null,
            name: 'Standard',
            nameBn: null,
            imageUrl: null,
            price: service.basePrice,
            originalPrice: null,
            priceUnit: service.priceUnit,
            durationMin: null,
          },
        ];
    const reviews = await this.getReviews({ serviceId: service.id }, 1, 5);
    const servedCount = await this.prisma.order.count({
      where: {
        orderStatus: OrderStatus.COMPLETED,
        items: { some: { subServiceId: service.id } },
      },
    });

    const { category, faqs, included, excluded, details, ...rest } = service;
    return {
      ...rest,
      variants,
      mainService: {
        id: category.id,
        name: category.name,
        nameBn: category.nameBn,
      },
      overview: {
        included: ownOrInherited(included, category.included),
        excluded: ownOrInherited(excluded, category.excluded),
      },
      faqs: [...faqs, ...category.faqs],
      // This package's own notes or disclaimer, shown under its options (details below may be inherited).
      packageDetails: details || null,
      howToOrder: category.howToOrder.length
        ? category.howToOrder
        : DEFAULT_HOW_TO_ORDER,
      details:
        details ||
        category.details ||
        service.description ||
        category.description ||
        null,
      servedCount,
      reviews,
    };
  }

  /**
   * Public reviews of a sub-service (orders that contained it) or of a whole main service, newest first.
   * includeHidden (staff only): the list also holds reviews an admin hid, each marked; the star summary stays the
   * public one, so staff see the same rating clients see.
   */
  async getReviews(
    scope: { serviceId?: string; categoryId?: string },
    page = 1,
    pageSize = 10,
    options: { includeHidden?: boolean } = {},
  ) {
    const orderScope: Prisma.OrderWhereInput = scope.serviceId
      ? {
          OR: [
            { items: { some: { subServiceId: scope.serviceId } } },
            { serviceId: scope.serviceId },
          ],
        }
      : { categoryId: scope.categoryId };
    const where: Prisma.OrderReviewWhereInput = {
      ...PUBLIC_REVIEW,
      order: orderScope,
    };
    // Staff see hidden reviews too, but still only the client's side of the order.
    const listWhere: Prisma.OrderReviewWhereInput = options.includeHidden
      ? { side: ReviewSide.OF_PARTNER, status: 'ACTIVE', order: orderScope }
      : where;

    const [ratings, rows, totalItems] = await Promise.all([
      this.prisma.orderReview.findMany({
        where,
        select: { rating: true },
      }),
      this.prisma.orderReview.findMany({
        where: listWhere,
        orderBy: { createdAt: 'desc' },
        skip: (Math.max(1, page) - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          isPublic: true,
          rating: true,
          comment: true,
          createdAt: true,
          order: { select: { completedAt: true } },
          client: {
            select: { user: { select: { name: true, profilePhoto: true } } },
          },
        },
      }),
      this.prisma.orderReview.count({ where: listWhere }),
    ]);

    return {
      summary: summarizeRatings(ratings.map((row) => row.rating)),
      page,
      pageSize,
      /** How many reviews the list has in all (hidden ones included for staff). */
      totalItems,
      items: rows.map((row) => ({
        id: row.id,
        isPublic: row.isPublic,
        rating: row.rating,
        comment: row.comment,
        createdAt: row.createdAt,
        takenOn: row.order.completedAt,
        reviewerName: reviewerName(row.client.user.name),
        reviewerPicture: row.client.user.profilePhoto ?? null,
      })),
    };
  }

  /** Average rating, review count and completed-order count for each main service. */
  private async categoryStats(categoryIds: string[]) {
    const result = new Map<
      string,
      { rating: { average: number | null; count: number }; servedCount: number }
    >();
    if (categoryIds.length === 0) return result;

    const [ratings, served] = await Promise.all([
      this.prisma.orderReview.findMany({
        where: { ...PUBLIC_REVIEW, order: { categoryId: { in: categoryIds } } },
        select: {
          rating: true,
          order: { select: { categoryId: true } },
        },
      }),
      this.prisma.order.groupBy({
        by: ['categoryId'],
        where: {
          categoryId: { in: categoryIds },
          orderStatus: OrderStatus.COMPLETED,
        },
        _count: { _all: true },
      }),
    ]);

    for (const id of categoryIds) {
      const summary = summarizeRatings(
        ratings
          .filter((row) => row.order.categoryId === id)
          .map((row) => row.rating),
      );
      const servedCount =
        served.find((row) => row.categoryId === id)?._count._all ?? 0;
      result.set(id, {
        rating: { average: summary.average, count: summary.count },
        servedCount,
      });
    }
    return result;
  }

  private async subServiceRatings(serviceIds: string[]) {
    const result = new Map<string, { average: number | null; count: number }>();
    if (serviceIds.length === 0) return result;
    const rows = await this.prisma.orderReview.findMany({
      where: {
        ...PUBLIC_REVIEW,
        order: { items: { some: { subServiceId: { in: serviceIds } } } },
      },
      select: {
        rating: true,
        order: { select: { items: { select: { subServiceId: true } } } },
      },
    });
    for (const id of serviceIds) {
      const summary = summarizeRatings(
        rows
          .filter((row) =>
            row.order.items.some((item) => item.subServiceId === id),
          )
          .map((row) => row.rating),
      );
      result.set(id, { average: summary.average, count: summary.count });
    }
    return result;
  }
}
