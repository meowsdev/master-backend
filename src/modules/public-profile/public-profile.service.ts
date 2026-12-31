import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  PartnerLevel,
  ReviewSide,
  ServiceKind,
  UserRole,
} from '@prisma/client';
import { canSeeContactDetails } from '../../common/contact-privacy';
import { PrismaService } from '../../prisma/prisma.service';
import { isLoggedIn, liveSessionCountSelect } from '../auth/session-presence';
import { USER_PRESENCE } from '../chat/user-presence';
import type { UserPresence } from '../chat/user-presence';
import {
  ratingsFromPartners,
  ReceivedReview,
  reviewsFromClients,
} from '../partner-review/received-reviews';
import { PUBLISHED } from '../partner-review/review-publishing';

/** An order this user takes part in: as its client, its partner or its specialist. */
const takesPartIn = (userId: string): Prisma.OrderWhereInput => ({
  OR: [
    { client: { userId } },
    { partner: { userId } },
    { specialist: { userId } },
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
  /** The number is verified by OTP: the black tick beside the name. */
  isVerified: boolean;
  /** Paid verification: with isVerified the tick turns blue. */
  isPayVerified: boolean;
  /** Still in the app. False means they logged out, and the tick is shown faded (owner, 2026-12-19). */
  isLoggedIn: boolean;
  /** Connected right now, so a notification reaches them: the blue dot. Offline shows grey. */
  isOnline: boolean;
  /** null for staff: they have no orders or reviews. */
  stats: {
    rating: number;
    count: number;
    completedOrders: number;
    reviews: ReceivedReview[];
  } | null;
  /** Sub-services they take orders for (partners and specialists). */
  services: {
    id: string;
    name: string;
    nameBn: string | null;
    mainServiceId: string;
    mainServiceName: string;
  }[];
  /** Upazilas a partner takes orders in. Always empty for a digital partner, who works from anywhere. */
  areas: { districtId: number; upazilaId: number }[];
  /** Home & Field or Digital, for a partner; null for everyone else. Missing on an older client. */
  kind?: ServiceKind | null;
  /** A partner's level (New, Level 1, Level 2, Top Rated); null for everyone else. Optional for older clients. */
  level?: PartnerLevel | null;
}

/*
 * What a chat shows about one of its people when their name is tapped (WhatsApp's contact info): name, photo,
 * role, rating with the latest reviews, completed orders, services offered and service areas. Read-only, and
 * never the phone, address or money. Staff can open anyone; others only someone they share an order with,
 * themselves, or a staff member (name, photo and role only, the same as the chat already shows).
 */
@Injectable()
export class PublicProfileService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(USER_PRESENCE)
    private readonly presence?: UserPresence,
  ) {}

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
        isVerified: true,
        isPayVerified: true,
        ...liveSessionCountSelect(),
        partnerProfile: {
          select: {
            id: true,
            rating: true,
            companyName: true,
            level: true,
            // Home & Field or Digital: a digital partner is never shown a service area (docs/digital-service.md).
            kind: true,
          },
        },
        clientProfile: { select: { id: true, rating: true } },
      },
    });
    if (!target) throw new NotFoundException('User not found');

    const viewerIsStaff = canSeeContactDetails(viewer.role);
    const base = {
      id: target.id,
      name:
        target.partnerProfile?.companyName || target.name || target.username,
      profilePhoto: target.profilePhoto,
      role: target.role,
      districtId: target.districtId,
      upazilaId: target.upazilaId,
      // The verification tick beside the name: black for OTP, blue once the paid verification is on too.
      isVerified: target.isVerified,
      isPayVerified: target.isPayVerified,
      // Logged out: the tick fades, so the other side knows to send an SMS instead of a message.
      isLoggedIn: isLoggedIn(target),
      // Open socket = their app or page is running with working data: a notification will reach them now.
      isOnline: this.presence?.isUserOnline(target.id) ?? false,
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
      /*
       * An order was the only way to meet somebody until the Inbox arrived (owner, 2026-12-31). A client who
       * has written to a partner, or a partner who was written to, may read the other's profile before any
       * order exists -- otherwise the name at the top of the chat opens onto a refusal.
       */
      const thread = shared
        ? null
        : await this.prisma.chatSession.findFirst({
            where: {
              OR: [
                { clientId: viewer.id, directPartnerId: userId },
                { clientId: userId, directPartnerId: viewer.id },
              ],
            },
            select: { id: true },
          });
      if (!shared && !thread)
        throw new ForbiddenException(
          'You can only see people you have an order or a chat with',
        );
    }

    // A review an admin hid stays hidden from everyone but staff; an unpublished one (blind review) from everyone.
    const visible: Prisma.OrderReviewWhereInput = viewerIsStaff
      ? { ...PUBLISHED }
      : { isPublic: true, ...PUBLISHED };
    const [stats, services, areas] = await Promise.all([
      this.stats(target, visible),
      this.services(target.id, target.role),
      target.role === UserRole.PARTNER && target.partnerProfile
        ? this.prisma.partnerServiceArea.findMany({
            where: { partnerId: target.partnerProfile.id },
            orderBy: [{ districtId: 'asc' }, { upazilaId: 'asc' }],
            select: { districtId: true, upazilaId: true },
          })
        : Promise.resolve([]),
    ]);

    // The level clients see on a partner's profile ("Top Rated Partner" and so on).
    const level =
      target.role === UserRole.PARTNER
        ? (target.partnerProfile?.level ?? null)
        : null;
    return {
      ...base,
      stats,
      services,
      areas,
      level,
      kind: target.partnerProfile?.kind ?? null,
    };
  }

  private async stats(
    target: {
      id: string;
      role: UserRole;
      partnerProfile: { id: string; rating: Prisma.Decimal } | null;
      clientProfile: { id: string; rating: Prisma.Decimal } | null;
    },
    visible: Prisma.OrderReviewWhereInput,
  ) {
    const empty = { rating: 0, count: 0, completedOrders: 0, reviews: [] };

    if (target.role === UserRole.PARTNER) {
      if (!target.partnerProfile) return empty;
      const partnerId = target.partnerProfile.id;
      const [count, reviews, completedOrders] = await Promise.all([
        this.prisma.orderReview.count({
          where: { side: ReviewSide.OF_PARTNER, partnerId, ...visible },
        }),
        reviewsFromClients(this.prisma, { partnerId, ...visible }),
        this.completed({ partnerId }),
      ]);
      return {
        rating: Number(target.partnerProfile.rating),
        count,
        completedOrders,
        reviews: reviews.map(stripVisibility),
      };
    }

    if (target.role === UserRole.SPECIALIST) {
      const where: Prisma.OrderReviewWhereInput = {
        side: ReviewSide.OF_PARTNER,
        order: { specialist: { userId: target.id } },
        ...visible,
      };
      const [summary, reviews, completedOrders] = await Promise.all([
        this.prisma.orderReview.aggregate({
          where,
          _avg: { rating: true },
          _count: true,
        }),
        reviewsFromClients(this.prisma, where),
        this.completed({ specialist: { userId: target.id } }),
      ]);
      return {
        rating: Number((summary._avg.rating ?? 0).toFixed(2)),
        count: summary._count,
        completedOrders,
        reviews: reviews.map(stripVisibility),
      };
    }

    if (target.role === UserRole.CLIENT) {
      if (!target.clientProfile) return empty;
      const clientId = target.clientProfile.id;
      const [count, reviews, completedOrders] = await Promise.all([
        this.prisma.orderReview.count({
          where: { side: ReviewSide.OF_CLIENT, clientId, ...PUBLISHED },
        }),
        ratingsFromPartners(this.prisma, { clientId, ...PUBLISHED }),
        this.completed({ clientId }),
      ]);
      return {
        rating: Number(target.clientProfile.rating),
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
    if (role !== UserRole.PARTNER && role !== UserRole.SPECIALIST) return [];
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
