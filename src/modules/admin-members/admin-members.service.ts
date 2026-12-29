import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { counselorMay } from '../auth/counselor-permissions';
import { isLoggedIn, liveSessionCountSelect } from '../auth/session-presence';
import { USER_PRESENCE } from '../chat/user-presence';
import type { UserPresence } from '../chat/user-presence';
import {
  ActivityLogType,
  OfferStatus,
  OrderStatus,
  Prisma,
  ServiceKind,
  UserRole,
  UserStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  effectiveCommissionRate,
  readPlatformOrderCommission,
} from '../orders/orders.helpers';
import { partnerAccountWhere } from '../partner-kyc/kyc-rules';
import {
  partnerOrderChargePercent,
  readPartnerDueLimit,
  readPartnerOrderCharge,
} from '../platform-settings/platform-settings.service';
import { LocationsService } from '../locations/locations.service';
import {
  ratingsFromPartners,
  reviewsFromClients,
} from '../partner-review/received-reviews';
import { CreateMemberDto } from './dto/create-member.dto';
import { AdminPartnerProfileDto } from './dto/permanent-partner.dto';
import { PartnerServiceAreasService } from '../partner-service-areas/partner-service-areas.service';
import { ServiceAreaDto } from '../partner-service-areas/dto/set-service-areas.dto';
import { ServiceAssigneeService } from '../service-assignee/service-assignee.service';

/** A company employee's share for the platform: the company keeps the whole job (tips stay theirs). */
export const COMPANY_EMPLOYEE_COMMISSION = 100;
import { ModerationAction } from './dto/moderate-member.dto';
import { logModeration } from '../orders/activity-log';

/** The people staff manage here. Staff accounts are never moderated through this screen. */
const MANAGEABLE_ROLES: UserRole[] = [
  UserRole.PARTNER,
  UserRole.SPECIALIST,
  UserRole.CLIENT,
];

interface Actor {
  id: string;
  role: string;
}

const MEMBER_SELECT = {
  id: true,
  name: true,
  username: true,
  mobileNumber: true,
  email: true,
  profilePhoto: true,
  role: true,
  status: true,
  isRestricted: true,
  isVerified: true,
  /** Paid verification (premium): with isVerified it makes the tick beside the name blue. */
  isPayVerified: true,
  /** Live sessions, read back as `isLoggedIn`: a member who has left the app gets a faded tick. */
  ...liveSessionCountSelect(),
  districtId: true,
  upazilaId: true,
  createdAt: true,
  addresses: {
    select: { addressText: true, isDefault: true },
    orderBy: { createdAt: 'asc' as const },
    take: 5,
  },
  /// This member's moderation history out of the shared ActivityLog (the type filter is belt and braces: only
  /// USER_MODERATION rows point at a user).
  moderationLog: {
    where: { type: ActivityLogType.USER_MODERATION },
    select: { detail: true, reason: true, createdAt: true },
    orderBy: { createdAt: 'desc' as const },
    take: 10,
  },
} satisfies Prisma.UserSelect;

@Injectable()
export class AdminMembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly locations: LocationsService,
    private readonly areas: PartnerServiceAreasService,
    private readonly skills: ServiceAssigneeService,
    @Optional()
    @Inject(USER_PRESENCE)
    private readonly presence?: UserPresence,
  ) {}

  /**
   * Adds a partner or a client. The number is their identity and there is no sign-up step to wait for,
   * so the account starts active and verified; they sign in later with OTP on this number. A partner who
   * is given a location also starts with that upazila as the area they take orders in.
   */
  async create(data: CreateMemberDto) {
    const hasDistrict = data.districtId !== undefined;
    const hasUpazila = data.upazilaId !== undefined;
    if (hasDistrict !== hasUpazila)
      throw new BadRequestException(
        'Send the district and the upazila together',
      );
    if (
      hasDistrict &&
      !this.locations.isValidLocation(data.districtId!, data.upazilaId!)
    ) {
      throw new BadRequestException(
        'The upazila does not belong to the district',
      );
    }

    const existing = await this.prisma.user.findUnique({
      where: { mobileNumber: data.mobileNumber },
      select: { role: true },
    });
    if (existing) {
      throw new ConflictException(
        `This phone number is already registered as ${existing.role.toLowerCase()}. A number can only have one role.`,
      );
    }

    const role = data.role === 'PARTNER' ? UserRole.PARTNER : UserRole.CLIENT;
    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          mobileNumber: data.mobileNumber,
          name: data.name?.trim() || null,
          role,
          status: UserStatus.ACTIVE,
          isVerified: true,
          districtId: data.districtId,
          upazilaId: data.upazilaId,
        },
        select: { id: true, role: true },
      });
      if (role === UserRole.CLIENT) {
        await tx.clientProfile.create({ data: { userId: created.id } });
      } else {
        const partner = await tx.partnerProfile.create({
          data: {
            userId: created.id,
            companyName: data.companyName?.trim() || null,
          },
          select: { id: true },
        });
        if (hasDistrict)
          await tx.partnerServiceArea.create({
            data: {
              partnerId: partner.id,
              districtId: data.districtId!,
              upazilaId: data.upazilaId!,
            },
          });
      }
      // Their home address, which an order needs; it starts as their default one.
      const address = data.address?.trim();
      if (address)
        await tx.userAddress.create({
          data: { userId: created.id, addressText: address, isDefault: true },
        });
      return created;
    });
    return user;
  }

  /** Everything staff need to know about one partner, specialist or client. */
  async getDetails(memberId: string) {
    const member = await this.prisma.user.findUnique({
      where: { id: memberId },
      select: MEMBER_SELECT,
    });
    if (!member || !MANAGEABLE_ROLES.includes(member.role))
      throw new NotFoundException('Member not found');

    const { _count, ...memberFields } = member;
    const base = {
      ...memberFields,
      // Still in the app, or logged out and only reachable by SMS (owner, 2026-12-19).
      isLoggedIn: isLoggedIn({ _count }),
      // Connected right now (open socket), so a notification reaches them: the blue dot on their picture.
      isOnline: this.presence?.isUserOnline(memberId) ?? false,
      // The page's field is still `action`; the column behind it is the shared log's `detail`.
      moderationLog: memberFields.moderationLog.map(({ detail, ...rest }) => ({
        action: detail,
        ...rest,
      })),
      area: this.areaName(memberFields.districtId, memberFields.upazilaId),
    };
    if (member.role === UserRole.PARTNER)
      return { ...base, partner: await this.partnerSection(memberId) };
    if (member.role === UserRole.SPECIALIST)
      return { ...base, specialist: await this.specialistSection(memberId) };
    // A client who is also a partner (one number, both sides) or who applied to be one: staff see the partner
    // side too, with its KYC to review.
    const partnerAccount = await this.prisma.partnerProfile.findFirst({
      where: { userId: memberId, ...partnerAccountWhere() },
      select: { id: true },
    });
    return {
      ...base,
      client: await this.clientSection(memberId),
      ...(partnerAccount
        ? { partner: await this.partnerSection(memberId) }
        : {}),
    };
  }

  /**
   * Turns a partner's auto-approval on or off (off by default): their hold / cancel requests and job costs that wait
   * an hour for an admin are then approved on their own (OrderAutoApproveScheduler). Off: an admin always answers.
   */
  async setAutoApprove(memberId: string, enabled: boolean) {
    const updated = await this.prisma.partnerProfile.updateMany({
      where: { userId: memberId },
      data: { autoApproveRequests: enabled },
    });
    if (updated.count === 0) throw new NotFoundException('Partner not found');
    return this.getDetails(memberId);
  }

  /**
   * Marks a partner as a company employee ("Permanent", owner 2026-12-09) or back. On: commission 100% (the company
   * keeps the job; tips stay theirs) and they may have no specialists. Off: back to the global commission. Orders
   * they already have keep their percent, as with any commission change.
   */
  async setCompanyEmployee(memberId: string, enabled: boolean) {
    const profile = await this.prisma.partnerProfile.findUnique({
      where: { userId: memberId },
      select: { id: true, _count: { select: { specialistProfiles: true } } },
    });
    if (!profile) throw new NotFoundException('Partner not found');
    if (enabled && profile._count.specialistProfiles > 0)
      throw new ConflictException(
        `This partner has ${profile._count.specialistProfiles} specialist(s). Move them to another partner first: a permanent partner works alone.`,
      );
    await this.prisma.partnerProfile.update({
      where: { id: profile.id },
      data: enabled
        ? {
            isCompanyEmployee: true,
            commissionRate: COMPANY_EMPLOYEE_COMMISSION,
          }
        : { isCompanyEmployee: false, commissionRate: null },
    });
    return this.getDetails(memberId);
  }

  /** Auto-verified: the partner may get orders without an approved KYC, and shows as verified. */
  async setAutoVerified(memberId: string, enabled: boolean) {
    const updated = await this.prisma.partnerProfile.updateMany({
      where: { userId: memberId },
      data: { isAutoVerified: enabled },
    });
    if (updated.count === 0) throw new NotFoundException('Partner not found');
    return this.getDetails(memberId);
  }

  /**
   * Paid verification (owner, 2026-12-17): an admin switches it on once the payment is in. With the number's own OTP
   * verification it turns the tick beside the name blue; on its own it shows nothing. Works for any member, not only
   * partners, since clients and specialists can pay for it too.
   */
  async setPayVerified(memberId: string, enabled: boolean) {
    const updated = await this.prisma.user.updateMany({
      where: { id: memberId },
      data: { isPayVerified: enabled },
    });
    if (updated.count === 0) throw new NotFoundException('Member not found');
    return this.getDetails(memberId);
  }

  /** An admin edits a partner's name, shop / company name and home area. */
  async setPartnerProfile(memberId: string, dto: AdminPartnerProfileDto) {
    const member = await this.prisma.user.findUnique({
      where: { id: memberId },
      select: {
        districtId: true,
        upazilaId: true,
        partnerProfile: { select: { id: true } },
      },
    });
    if (!member?.partnerProfile)
      throw new NotFoundException('Partner not found');
    const districtId = dto.districtId ?? member.districtId;
    const upazilaId = dto.upazilaId ?? member.upazilaId;
    if (
      (dto.districtId !== undefined || dto.upazilaId !== undefined) &&
      !(
        districtId &&
        upazilaId &&
        this.locations.isValidLocation(districtId, upazilaId)
      )
    )
      throw new BadRequestException(
        'The upazila does not belong to its district',
      );
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: memberId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.districtId !== undefined || dto.upazilaId !== undefined
            ? { districtId, upazilaId }
            : {}),
        },
      }),
      ...(dto.companyName !== undefined
        ? [
            this.prisma.partnerProfile.update({
              where: { id: member.partnerProfile.id },
              data: { companyName: dto.companyName?.trim() || null },
            }),
          ]
        : []),
    ]);
    return this.getDetails(memberId);
  }

  /** An admin replaces the upazilas a partner takes orders in (the same rule as the partner's own screen). */
  async setPartnerAreas(memberId: string, areas: ServiceAreaDto[]) {
    await this.areas.replace(memberId, areas);
    return this.getDetails(memberId);
  }

  /** An admin replaces the services (skills) a partner works in (the same rule as the partner's own screen). */
  async setPartnerSkills(memberId: string, serviceIds: string[]) {
    const profile = await this.prisma.partnerProfile.findUnique({
      where: { userId: memberId },
      select: { id: true },
    });
    if (!profile) throw new NotFoundException('Partner not found');
    await this.skills.syncMySkills(memberId, serviceIds);
    return this.getDetails(memberId);
  }

  /**
   * Sets a partner's own commission percent. New orders, and orders they accept from now on, use it; an order
   * they already have keeps the percent it was given (Order.commissionRate).
   */
  async setCommission(memberId: string, commissionRate: number | null) {
    const updated = await this.prisma.partnerProfile.updateMany({
      where: { userId: memberId },
      data: { commissionRate },
    });
    if (updated.count === 0) throw new NotFoundException('Partner not found');
    return this.getDetails(memberId);
  }

  /**
   * Sets how much this partner may owe and still accept work, in taka, or null to follow the limit every
   * partner shares. It is read the next time somebody tries to accept: no running order is touched, and a
   * company employee is never stopped by a due whatever this says.
   */
  async setDueLimit(memberId: string, dueLimit: number | null) {
    const updated = await this.prisma.partnerProfile.updateMany({
      where: { userId: memberId },
      data: { dueLimit },
    });
    if (updated.count === 0) throw new NotFoundException('Partner not found');
    return this.getDetails(memberId);
  }

  /**
   * Sets this partner's charge on orders they create themselves (Partner created), or null to follow the admin's
   * one rule for every partner again. New orders only; orders they already have keep their percent.
   */
  async setOwnOrderCharge(memberId: string, rate: number | null) {
    const updated = await this.prisma.partnerProfile.updateMany({
      where: { userId: memberId },
      data: { ownOrderChargeRate: rate },
    });
    if (updated.count === 0) throw new NotFoundException('Partner not found');
    return this.getDetails(memberId);
  }

  async moderate(
    actor: Actor,
    memberId: string,
    action: ModerationAction,
    reason?: string,
  ) {
    if (actor.id === memberId)
      throw new ForbiddenException('You cannot moderate your own account');
    const isBanAction = action === 'BAN' || action === 'UNBAN';
    // Banning is the heaviest step, so it stays with admins; managers may restrict and block.
    if (
      isBanAction &&
      actor.role !== UserRole.ADMIN &&
      !counselorMay(actor.role, 'canBanMembers')
    )
      throw new ForbiddenException('Only an admin can ban or unban');

    const member = await this.prisma.user.findUnique({
      where: { id: memberId },
      select: {
        id: true,
        role: true,
        status: true,
        isRestricted: true,
        partnerProfile: { select: { id: true, partnerStatus: true } },
      },
    });
    if (!member || !MANAGEABLE_ROLES.includes(member.role))
      throw new NotFoundException('Member not found');

    // Block / Ban of a partner closes their partner side only; the number stays a client (owner, 2026-12-09).
    const partnerSide = this.partnerSideStatus(action, member);
    if (partnerSide) {
      await this.moderatePartnerSide(
        actor,
        member,
        action,
        partnerSide,
        reason,
      );
      return this.getDetails(memberId);
    }

    const change = this.planChange(action, member);

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: memberId }, data: change });
      await logModeration(tx, {
        userId: memberId,
        actorId: actor.id,
        detail: action,
        reason: reason?.trim() || null,
      });

      // Locked-out people lose their sessions at once, so no refresh token keeps them signed in.
      if (change.status && change.status !== UserStatus.ACTIVE) {
        await tx.refreshToken.updateMany({
          where: { userId: memberId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      // A partner who is no longer fit to take orders stops being offered the ones still open.
      if (
        change.isRestricted === true ||
        (change.status && change.status !== UserStatus.ACTIVE)
      ) {
        await tx.orderOffer.updateMany({
          where: {
            partner: { userId: memberId },
            status: OfferStatus.OFFERED,
          },
          data: { status: OfferStatus.WITHDRAWN, respondedAt: new Date() },
        });
      }
    });

    return this.getDetails(memberId);
  }

  /**
   * Whether Block / Ban (and their lifting) act on the partner side only, and the partner status it sets:
   * - BLOCK / BAN of someone on the partner side now: their partner side (they become a client);
   * - UNBLOCK / UNBAN of an account whose own status is fine but whose partner side is blocked / banned: that side;
   * - everything else (a client, a specialist, an account-wide block from before): the whole account, as before.
   * So a whole-account ban is still possible: ban the partner side, then ban the client that remains.
   */
  private partnerSideStatus(
    action: ModerationAction,
    member: {
      role: UserRole;
      status: UserStatus;
      partnerProfile: { partnerStatus: UserStatus } | null;
    },
  ): UserStatus | null {
    const side = member.partnerProfile?.partnerStatus;
    if (!member.partnerProfile || side === undefined) return null;
    if (
      (action === 'BLOCK' || action === 'BAN') &&
      member.role === UserRole.PARTNER &&
      member.status === UserStatus.ACTIVE
    ) {
      if (action === 'BLOCK' && side === UserStatus.BANNED)
        throw new BadRequestException('This partner is banned');
      return action === 'BAN' ? UserStatus.BANNED : UserStatus.SUSPENDED;
    }
    if (member.status !== UserStatus.ACTIVE) return null;
    if (action === 'UNBLOCK' && side === UserStatus.SUSPENDED)
      return UserStatus.ACTIVE;
    if (action === 'UNBAN' && side === UserStatus.BANNED)
      return UserStatus.ACTIVE;
    return null;
  }

  /**
   * Closes or reopens the partner side. Closing moves them to the client side at once (every request reads the
   * role fresh) and withdraws their open offers; they stay signed in. Their running orders stay as they are for staff
   * to move with Send to a partner, and their specialists stay in the team. Reopening lets them switch back.
   */
  private async moderatePartnerSide(
    actor: Actor,
    member: {
      id: string;
      role: UserRole;
      partnerProfile: { id: string } | null;
    },
    action: ModerationAction,
    partnerStatus: UserStatus,
    reason?: string,
  ) {
    const profileId = member.partnerProfile!.id;
    const isClosing = partnerStatus !== UserStatus.ACTIVE;
    await this.prisma.$transaction(async (tx) => {
      await tx.partnerProfile.update({
        where: { id: profileId },
        data: { partnerStatus },
      });
      if (isClosing && member.role === UserRole.PARTNER) {
        await tx.clientProfile.upsert({
          where: { userId: member.id },
          update: {},
          create: { userId: member.id },
        });
        await tx.user.update({
          where: { id: member.id },
          data: { role: UserRole.CLIENT },
        });
      }
      if (isClosing) {
        await tx.orderOffer.updateMany({
          where: { partnerId: profileId, status: OfferStatus.OFFERED },
          data: { status: OfferStatus.WITHDRAWN, respondedAt: new Date() },
        });
      }
      await logModeration(tx, {
        userId: member.id,
        actorId: actor.id,
        detail: `PARTNER_${action}`,
        reason: reason?.trim() || null,
      });
    });
  }

  /** What each action changes, and which state it is allowed to start from. */
  private planChange(
    action: ModerationAction,
    member: { status: UserStatus; isRestricted: boolean },
  ): Prisma.UserUpdateInput {
    switch (action) {
      case 'RESTRICT':
        return { isRestricted: true };
      case 'UNRESTRICT':
        return { isRestricted: false };
      case 'BLOCK':
        if (member.status === UserStatus.BANNED)
          throw new BadRequestException('This account is banned');
        return { status: UserStatus.SUSPENDED };
      case 'UNBLOCK':
        if (member.status !== UserStatus.SUSPENDED)
          throw new BadRequestException('This account is not blocked');
        return { status: UserStatus.ACTIVE };
      case 'BAN':
        return { status: UserStatus.BANNED };
      case 'UNBAN':
        if (member.status !== UserStatus.BANNED)
          throw new BadRequestException('This account is not banned');
        return { status: UserStatus.ACTIVE };
    }
  }

  private areaName(districtId: number | null, upazilaId: number | null) {
    if (!districtId) return null;
    const district = this.locations
      .getDistricts()
      .find((item) => item.id === districtId);
    const upazila = upazilaId
      ? this.locations
          .getUpazilas(districtId)
          .find((item) => item.id === upazilaId)
      : null;
    return (
      [upazila?.bnName, district?.bnName].filter(Boolean).join(', ') || null
    );
  }

  private async partnerSection(userId: string) {
    const profile = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        companyName: true,
        // Home & Field or Digital (docs/digital-service.md): shown beside their name in the panel.
        kind: true,
        bio: true,
        rating: true,
        level: true,
        experienceYears: true,
        isAvailable: true,
        isBlockedForNegative: true,
        walletBalance: true,
        commissionRate: true,
        dueLimit: true,
        ownOrderChargeRate: true,
        autoApproveRequests: true,
        isCompanyEmployee: true,
        isAutoVerified: true,
        partnerStatus: true,
        totalCompletedOrders: true,
        kyc: { select: { status: true } },
        serviceAreas: { select: { districtId: true, upazilaId: true } },
        specialistProfiles: {
          select: {
            id: true,
            lastLoginAt: true,
            user: {
              select: {
                id: true,
                name: true,
                username: true,
                mobileNumber: true,
                status: true,
                profilePhoto: true,
              },
            },
          },
        },
        _count: { select: { orders: true } },
      },
    });
    if (!profile) return null;

    const [
      skills,
      ordersByStatus,
      reviews,
      globalOwnOrderCharge,
      globalCommission,
      globalDueLimit,
    ] = await Promise.all([
      this.prisma.serviceAssignee.count({
        where: { userId, isActive: true },
      }),
      this.prisma.order.groupBy({
        by: ['orderStatus'],
        where: {
          partnerId: profile.id,
          NOT: { orderStatus: OrderStatus.PENDING },
        },
        _count: true,
      }),
      reviewsFromClients(this.prisma, { partnerId: profile.id }),
      readPartnerOrderCharge(this.prisma),
      readPlatformOrderCommission(this.prisma),
      readPartnerDueLimit(this.prisma),
    ]);

    // The services they work in, for the admin's skills editor.
    const skillIds = (
      await this.prisma.serviceAssignee.findMany({
        where: { userId, isActive: true },
        select: { serviceId: true },
      })
    ).map((skill) => skill.serviceId);

    const { walletBalance, serviceAreas, specialistProfiles, ...rest } =
      profile;
    return {
      ...rest,
      rating: Number(rest.rating),
      // Orders from the platform: their own percent, or the global rate while none is set (shown as such).
      commissionRate: effectiveCommissionRate(
        rest.commissionRate,
        globalCommission,
      ),
      commissionIsCustom: rest.commissionRate !== null,
      globalCommissionRate: globalCommission,
      // Orders this partner creates themselves: their own percent if set (null = the global rule, shown beside it).
      ownOrderChargeRate:
        rest.ownOrderChargeRate === null
          ? null
          : Number(rest.ownOrderChargeRate),
      globalOwnOrderChargeRate: partnerOrderChargePercent(globalOwnOrderCharge),
      // A negative wallet is what the partner owes the platform.
      dueAmount: Number(walletBalance) < 0 ? -Number(walletBalance) : 0,
      // The wallet itself, as staff see it in the panel's header: below zero is a due, above it is their money.
      walletBalance: Number(walletBalance),
      // How much they may owe and still accept work: their own limit, or the one everyone shares.
      dueLimit: rest.dueLimit ?? globalDueLimit,
      dueLimitIsCustom: rest.dueLimit !== null,
      globalDueLimit,
      skillCount: skills,
      skillIds,
      areas: serviceAreas.map((area) => ({
        ...area,
        name: this.areaName(area.districtId, area.upazilaId),
      })),
      specialists: specialistProfiles.map((specialist) => ({
        ...specialist.user,
        lastLoginAt: specialist.lastLoginAt,
        // The specialist profile id, for staff's "remove from this partner".
        profileId: specialist.id,
      })),
      ordersByStatus: Object.fromEntries(
        ordersByStatus.map((row) => [row.orderStatus, row._count]),
      ),
      reviews,
    };
  }

  private async specialistSection(userId: string) {
    // A specialist account made outside the admin form (seed data, an older import) can lack its profile row.
    // Without it there is nothing to attach a partner to, so the row is created here; it is empty and harmless.
    const profile = await this.prisma.specialistProfile.upsert({
      where: { userId },
      update: {},
      create: { userId },
      select: {
        id: true,
        lastLoginAt: true,
        partnerAgencyId: true,
        partnerAgency: {
          select: {
            companyName: true,
            user: {
              select: { name: true, username: true, mobileNumber: true },
            },
          },
        },
        _count: { select: { orders: true } },
      },
    });
    // Clients review the order; the specialist who did it sees those reviews on their profile.
    const reviews = await reviewsFromClients(this.prisma, {
      order: { specialistId: profile.id },
    });
    return (
      profile && {
        // The specialist profile id is what "change partner" is sent against.
        profileId: profile.id,
        lastLoginAt: profile.lastLoginAt,
        orderCount: profile._count.orders,
        // Home & Field, Digital or both: a specialist has no kind of their own, the work they tick says it
        // (owner, 2026-12-29). Empty while they have ticked nothing.
        kinds: await this.specialistKinds(userId),
        reviews,
        partner: profile.partnerAgency && {
          profileId: profile.partnerAgencyId,
          name:
            profile.partnerAgency.companyName ||
            profile.partnerAgency.user.name ||
            profile.partnerAgency.user.username,
          mobileNumber: profile.partnerAgency.user.mobileNumber,
        },
      }
    );
  }

  /** The kinds of work a specialist has ticked, each kind once (the category they sit under says which). */
  private async specialistKinds(userId: string): Promise<ServiceKind[]> {
    const skills = await this.prisma.serviceAssignee.findMany({
      where: { userId, isActive: true },
      select: {
        service: {
          select: {
            category: {
              select: { kind: true, group: { select: { kind: true } } },
            },
          },
        },
      },
    });
    const kinds = new Set<ServiceKind>();
    for (const skill of skills)
      kinds.add(
        skill.service.category.group?.kind ?? skill.service.category.kind,
      );
    return [...kinds];
  }

  private async clientSection(userId: string) {
    const profile = await this.prisma.clientProfile.findUnique({
      where: { userId },
      select: { id: true, rating: true },
    });
    if (!profile)
      return {
        orderCount: 0,
        ordersByStatus: {},
        totalSpent: 0,
        rating: 0,
        recentOrders: [],
        services: [],
        ratings: [],
      };

    const where = { clientId: profile.id };
    const [byStatus, spent, recent, perService, ratings] = await Promise.all([
      this.prisma.order.groupBy({ by: ['orderStatus'], where, _count: true }),
      this.prisma.order.aggregate({
        where: { ...where, orderStatus: OrderStatus.COMPLETED },
        _sum: { totalPrice: true },
      }),
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: {
          id: true,
          referenceCode: true,
          orderStatus: true,
          totalPrice: true,
          createdAt: true,
          service: { select: { name: true } },
          partner: {
            select: {
              companyName: true,
              user: { select: { name: true, username: true } },
            },
          },
        },
      }),
      this.prisma.order.groupBy({
        by: ['serviceId'],
        where,
        _count: true,
        orderBy: { _count: { serviceId: 'desc' } },
        take: 8,
      }),
      // What partners and specialists said about this client after their orders.
      ratingsFromPartners(this.prisma, where),
    ]);

    const serviceNames = await this.prisma.service.findMany({
      where: { id: { in: perService.map((row) => row.serviceId) } },
      select: { id: true, name: true },
    });
    const nameById = new Map(
      serviceNames.map((service) => [service.id, service.name]),
    );

    return {
      orderCount: byStatus.reduce((sum, row) => sum + row._count, 0),
      ordersByStatus: Object.fromEntries(
        byStatus.map((row) => [row.orderStatus, row._count]),
      ),
      totalSpent: Number(spent._sum.totalPrice ?? 0),
      rating: Number(profile.rating),
      ratings,
      recentOrders: recent.map((order) => ({
        id: order.id,
        referenceCode: order.referenceCode,
        orderStatus: order.orderStatus,
        totalPrice: Number(order.totalPrice),
        createdAt: order.createdAt,
        serviceName: order.service.name,
        partnerName:
          order.partner.companyName ||
          order.partner.user.name ||
          order.partner.user.username,
      })),
      services: perService.map((row) => ({
        name: nameById.get(row.serviceId) ?? 'Service',
        count: row._count,
      })),
    };
  }
}
