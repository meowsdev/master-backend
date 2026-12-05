import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ProviderLevel, UserRole } from '@prisma/client';
import { canSeeContactDetails } from '../../common/contact-privacy';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ratingsFromProviders,
  ReceivedReview,
  reviewsFromCustomers,
} from '../provider-review/received-reviews';
import { PUBLISHED } from '../provider-review/review-publishing';

/** An order this user takes part in: as its customer, its provider or its technician. */
const takesPartIn = (userId: string): Prisma.OrderWhereInput => ({
  OR: [
    { customer: { userId } },
    { provider: { userId } },
    { technician: { userId } },
  ],
});

const STAFF_TARGET_ROLES: UserRole[] = [
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.SUPPORT,
  UserRole.HR,
  UserRole.COUNSELOR,
];

export interface PublicProfile {
  id: string;
  name: string | null;
  profilePhoto: string | null;
  role: UserRole;
  districtId: number | null;
  upazilaId: number | null;
  /** null for staff: they have no orders or reviews. */
  stats: {
    rating: number;
    count: number;
    completedOrders: number;
    reviews: ReceivedReview[];
  } | null;
  /** Sub-services they take orders for (providers and technicians). */
  services: {
    id: string;
    name: string;
    nameBn: string | null;
    mainServiceId: string;
    mainServiceName: string;
  }[];
  /** Upazilas a provider takes orders in. */
  areas: { districtId: number; upazilaId: number }[];
  /** A provider's level (New, Level 1, Level 2, Top Rated); null for everyone else. Optional for older clients. */
  level?: ProviderLevel | null;
}

/*
 * What a chat shows about one of its people when their name is tapped (WhatsApp's contact info): name, photo,
 * role, rating with the latest reviews, completed orders, services offered and service areas. Read-only, and
 * never the phone, address or money. Staff can open anyone; others only someone they share an order with,
 * themselves, or a staff member (name, photo and role only, the same as the chat already shows).
 */
@Injectable()
export class PublicProfileService {
  constructor(private readonly prisma: PrismaService) {}

  async get(
    viewer: { id: string; role: string },
    userId: string,
  ): Promise<PublicProfile> {
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        username: true,
        profilePhoto: true,
        role: true,
        districtId: true,
        upazilaId: true,
        providerProfile: {
          select: { id: true, rating: true, companyName: true, level: true },
        },
        customerProfile: { select: { id: true, rating: true } },
      },
    });
    if (!target) throw new NotFoundException('User not found');

    const viewerIsStaff = canSeeContactDetails(viewer.role);
    const base = {
      id: target.id,
      name:
        target.providerProfile?.companyName || target.name || target.username,
      profilePhoto: target.profilePhoto,
      role: target.role,
      districtId: target.districtId,
      upazilaId: target.upazilaId,
    };

    if (STAFF_TARGET_ROLES.includes(target.role)) {
      return {
        ...base,
        districtId: null,
        upazilaId: null,
        stats: null,
        services: [],
        areas: [],
      };
    }

    if (!viewerIsStaff && viewer.id !== userId) {
      const shared = await this.prisma.order.findFirst({
        where: { AND: [takesPartIn(viewer.id), takesPartIn(userId)] },
        select: { id: true },
      });
      if (!shared)
        throw new ForbiddenException(
          'You can only see people you have an order with',
        );
    }

    // A review an admin hid stays hidden from everyone but staff; an unpublished one (blind review) from everyone.
    const visible: Prisma.ProviderReviewWhereInput = viewerIsStaff
      ? { ...PUBLISHED }
      : { isPublic: true, ...PUBLISHED };
    const [stats, services, areas] = await Promise.all([
      this.stats(target, visible),
      this.services(target.id, target.role),
      target.role === UserRole.PROVIDER && target.providerProfile
        ? this.prisma.providerServiceArea.findMany({
            where: { providerId: target.providerProfile.id },
            orderBy: [{ districtId: 'asc' }, { upazilaId: 'asc' }],
            select: { districtId: true, upazilaId: true },
          })
        : Promise.resolve([]),
    ]);

    // The level customers see on a provider's profile ("টপ রেটেড প্রোভাইডার" and so on).
    const level = target.role === UserRole.PROVIDER ? (target.providerProfile?.level ?? null) : null;
    return { ...base, stats, services, areas, level };
  }

  private async stats(
    target: {
      id: string;
      role: UserRole;
      providerProfile: { id: string; rating: Prisma.Decimal } | null;
      customerProfile: { id: string; rating: Prisma.Decimal } | null;
    },
    visible: Prisma.ProviderReviewWhereInput,
  ) {
    const empty = { rating: 0, count: 0, completedOrders: 0, reviews: [] };

    if (target.role === UserRole.PROVIDER) {
      if (!target.providerProfile) return empty;
      const providerId = target.providerProfile.id;
      const [count, reviews, completedOrders] = await Promise.all([
        this.prisma.providerReview.count({ where: { providerId, ...visible } }),
        reviewsFromCustomers(this.prisma, { providerId, ...visible }),
        this.completed({ providerId }),
      ]);
      return {
        rating: Number(target.providerProfile.rating),
        count,
        completedOrders,
        reviews: reviews.map(stripVisibility),
      };
    }

    if (target.role === UserRole.TECHNICIAN) {
      const where: Prisma.ProviderReviewWhereInput = {
        order: { technician: { userId: target.id } },
        ...visible,
      };
      const [summary, reviews, completedOrders] = await Promise.all([
        this.prisma.providerReview.aggregate({
          where,
          _avg: { customerRating: true },
          _count: true,
        }),
        reviewsFromCustomers(this.prisma, where),
        this.completed({ technician: { userId: target.id } }),
      ]);
      return {
        rating: Number((summary._avg.customerRating ?? 0).toFixed(2)),
        count: summary._count,
        completedOrders,
        reviews: reviews.map(stripVisibility),
      };
    }

    if (target.role === UserRole.CUSTOMER) {
      if (!target.customerProfile) return empty;
      const customerId = target.customerProfile.id;
      const [count, reviews, completedOrders] = await Promise.all([
        this.prisma.customerRating.count({ where: { customerId, ...PUBLISHED } }),
        ratingsFromProviders(this.prisma, { customerId, ...PUBLISHED }),
        this.completed({ customerId }),
      ]);
      return {
        rating: Number(target.customerProfile.rating),
        count,
        completedOrders,
        reviews,
      };
    }

    return empty;
  }

  private completed(where: Prisma.OrderWhereInput) {
    return this.prisma.order.count({
      where: { ...where, orderStatus: 'COMPLETED' },
    });
  }

  private async services(userId: string, role: UserRole) {
    if (role !== UserRole.PROVIDER && role !== UserRole.TECHNICIAN) return [];
    const rows = await this.prisma.serviceAssignee.findMany({
      where: {
        userId,
        isActive: true,
        service: { isActive: true, isDeleted: false, isCustom: false },
      },
      select: {
        service: {
          select: {
            id: true,
            name: true,
            nameBn: true,
            category: { select: { id: true, name: true } },
          },
        },
      },
    });
    return rows.map(({ service }) => ({
      id: service.id,
      name: service.name,
      nameBn: service.nameBn,
      mainServiceId: service.category.id,
      mainServiceName: service.category.name,
    }));
  }
}

/** The admin-only visibility flag and review id are not part of a public profile. */
const stripVisibility = (review: ReceivedReview): ReceivedReview => ({
  orderId: review.orderId,
  referenceCode: review.referenceCode,
  rating: review.rating,
  comment: review.comment,
  createdAt: review.createdAt,
  fromName: review.fromName,
});
