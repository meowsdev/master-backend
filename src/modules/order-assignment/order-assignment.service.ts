import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  KycStatus,
  OfferStatus,
  OrderStatus,
  Prisma,
  ServiceKind,
  UserRole,
  UserStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderDispatchService } from '../order-dispatch/order-dispatch.service';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import type { UserEventPublisher } from '../order-dispatch/user-events';
import { acceptanceStamp } from '../orders/order-view';
import { reassignBlock } from '../order-dispatch/order-reassignment.service';
import { AssignmentMode } from './dto/assign-order.dto';
import { assertValidSchedule } from '../order-placement/order-schedule';
import { slotWindow } from '../order-timing/timing-rules';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { partnerBlockedReason } from '../../common/partner-eligibility';
import { readPartnerDueLimit } from '../platform-settings/platform-settings.service';
import { logAssignment } from '../orders/activity-log';

interface PartnerRow {
  id: string;
  isAvailable: boolean;
  isBlockedForNegative: boolean;
  walletBalance: Prisma.Decimal | number;
  isCompanyEmployee: boolean;
  dueLimit: number | null;
  user: {
    id: string;
    status: UserStatus;
    isRestricted: boolean;
    serviceAssignments: Array<{ id: string }>;
  };
}

/**
 * Staff send an order that no partner has taken to one chosen partner. The same rules as automatic dispatch
 * decide who may receive it (active, not restricted, not wallet-blocked, available, offers this service); only the
 * area check is left to the admin, who sees whether the partner covers the place and may send it anyway.
 */
@Injectable()
export class OrderAssignmentService {
  private readonly logger = new Logger(OrderAssignmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatch: OrderDispatchService,
    @Inject(USER_EVENT_PUBLISHER) private readonly events: UserEventPublisher,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /** Every partner with what stops them (if anything) and whether they cover this order's place. */
  async listAssignable(orderId: string) {
    const order = await this.loadOrder(this.prisma, orderId);
    // A running order nobody reached yet may go to another partner (reassign); its own partner is left out.
    const isReassign = order.orderStatus !== OrderStatus.PENDING;
    if (isReassign) {
      const block = reassignBlock(order);
      if (block) throw new ConflictException(block);
    }

    // A digital order goes to digital partners, a Home & Field order to Home & Field ones (owner, 2026-12-12).
    // Every partner who existed before the two kinds is HOME, so this list reads as it always did.
    const isDigitalOrder = order.serviceKind === ServiceKind.DIGITAL;
    // Read once for the whole list: the limit a partner without one of their own is measured against.
    const globalDueLimit = await readPartnerDueLimit(this.prisma);
    const partners = await this.prisma.partnerProfile.findMany({
      where: {
        kind: order.serviceKind,
        /*
         * A Home & Field order asks for accounts that are on the partner side right now, as it always has.
         * A digital order also lists someone whose partner side is approved but who is sitting on their client
         * side (Switch Account): nothing about digital work needs them to be switched over, and waiting for them
         * to log in and switch would leave an order with nobody to give it to (owner, 2026-12-12).
         */
        ...(isDigitalOrder
          ? {
              OR: [
                { user: { role: UserRole.PARTNER } },
                {
                  user: { role: UserRole.CLIENT },
                  kyc: { status: KycStatus.APPROVED },
                },
              ],
            }
          : { user: { role: UserRole.PARTNER } }),
        ...(isReassign ? { id: { not: order.partnerId } } : {}),
      },
      select: {
        id: true,
        companyName: true,
        // Staff see a "Permanent" tag on company employees (owner, 2026-12-09).
        isCompanyEmployee: true,
        rating: true,
        isAvailable: true,
        isBlockedForNegative: true,
        // How much they owe, and the limit it is measured against (owner, 2026-12-13).
        walletBalance: true,
        dueLimit: true,
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            mobileNumber: true,
            profilePhoto: true,
            status: true,
            isRestricted: true,
            serviceAssignments: {
              where: { serviceId: order.serviceId, isActive: true },
              select: { id: true },
            },
          },
        },
        serviceAreas: { select: { districtId: true, upazilaId: true } },
        orderOffers: { where: { orderId }, select: { status: true } },
      },
    });

    const rows = partners.map(
      ({ serviceAreas, orderOffers, rating, ...partner }) => {
        const blockedReason = this.blockedReason(
          partner,
          order.clientUserId,
          order.isCustomService,
          globalDueLimit,
        );
        // A digital partner works everywhere, so the order's place does not count for or against them.
        const isDigital = isDigitalOrder;
        const location = isDigital ? null : order.location;
        return {
          ...partner,
          rating: Number(rating),
          blockedReason,
          canAssign: blockedReason === null,
          coversUpazila:
            isDigital ||
            Boolean(
              location &&
              serviceAreas.some(
                (area) => area.upazilaId === location.upazilaId,
              ),
            ),
          coversDistrict:
            isDigital ||
            Boolean(
              location &&
              serviceAreas.some(
                (area) => area.districtId === location.districtId,
              ),
            ),
          hasOpenOffer: orderOffers.some(
            (offer) => offer.status === OfferStatus.OFFERED,
          ),
        };
      },
    );

    // Those who can take it and cover the place first, then the rest by rating.
    const rank = (row: (typeof rows)[number]) =>
      (row.canAssign ? 0 : 4) +
      (row.coversUpazila ? 0 : row.coversDistrict ? 1 : 2);
    return rows.sort((a, b) => rank(a) - rank(b) || b.rating - a.rating);
  }

  /**
   * OFFER (owner, 2026-12-08): no partner is chosen; the order goes out the system's way, to the next group of
   * partners (5 by default) at a time from the top of the ranking, the first to accept takes it, and if nobody does
   * the next group is asked. It starts a fresh round, so those asked before are asked again. ASSIGN: the order is the
   * chosen partner's at once.
   */
  async assign(
    actor: { id: string },
    orderId: string,
    partnerProfileId: string | undefined,
    mode: AssignmentMode,
    visit?: { scheduledDate?: string; timeSlot?: string },
  ) {
    // An Unassigned (held) order has only a stand-in day: the real visit is chosen when it is sent on.
    const hasVisit = Boolean(visit?.scheduledDate && visit?.timeSlot);
    if (visit && (visit.scheduledDate || visit.timeSlot) && !hasVisit)
      throw new BadRequestException(
        'Choose both the visit day and the time slot',
      );
    if (hasVisit) assertValidSchedule(visit!.scheduledDate!, visit!.timeSlot!);
    if (mode === 'ASSIGN' && !partnerProfileId)
      throw new BadRequestException('Choose a partner to assign the order to');

    const result = await this.prisma.$transaction(async (tx) => {
      // The same lock automatic dispatch takes, so a wave and an admin cannot hand the order out at once.
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
      );
      const order = await this.loadOrder(tx, orderId);
      if (order.orderStatus !== OrderStatus.PENDING)
        throw new ConflictException(
          'This order is no longer waiting for a partner',
        );
      // Staff's Unassigned order has no visit yet; an unserved one keeps the day the client chose.
      if (order.isOnHold && !order.unservedAt && !hasVisit)
        throw new BadRequestException(
          'Choose the visit day and time for this order first',
        );

      let partner: { id: string; user: { id: string } } | null = null;
      if (mode === 'ASSIGN') {
        const row = await tx.partnerProfile.findUnique({
          where: { id: partnerProfileId },
          select: {
            id: true,
            isAvailable: true,
            isBlockedForNegative: true,
            walletBalance: true,
            isCompanyEmployee: true,
            dueLimit: true,
            user: {
              select: {
                id: true,
                status: true,
                isRestricted: true,
                serviceAssignments: {
                  where: { serviceId: order.serviceId, isActive: true },
                  select: { id: true },
                },
              },
            },
          },
        });
        if (!row) throw new NotFoundException('Partner not found');
        const reason = this.blockedReason(
          row,
          order.clientUserId,
          order.isCustomService,
          await readPartnerDueLimit(tx),
        );
        if (reason)
          throw new BadRequestException(
            `This partner cannot be given the order: ${reason}`,
          );
        partner = row;
      }

      if (hasVisit) {
        await tx.orderBookingDetail.updateMany({
          where: { orderId },
          data: {
            scheduledDate: new Date(`${visit!.scheduledDate}T00:00:00.000Z`),
            timeSlot: visit!.timeSlot!,
          },
        });
      }

      if (partner) {
        await this.giveToOne(tx, orderId, partner.id);
        await logAssignment(tx, {
          orderId,
          actorId: actor.id,
          partnerId: partner.id,
          detail: mode,
        });
      }
      return {
        partnerUserId: partner?.user.id ?? null,
        serviceName: order.serviceName,
        referenceCode: order.referenceCode,
      };
    });

    if (mode === 'OFFER') {
      // The system's own waves (OrderDispatchService), started afresh; it tells the asked partners' apps itself.
      const offeredCount = await this.dispatch.dispatchNextWave(
        orderId,
        undefined,
        undefined,
        { freshRoundBy: actor.id },
      );
      if (offeredCount === 0) {
        throw new BadRequestException(
          'No partner can be offered this order now (nobody available offers this service in its area). Use Assign directly to choose one.',
        );
      }
      return { orderId, partnerId: null, mode, offeredCount };
    }

    this.notify(orderId, {
      partnerUserId: result.partnerUserId!,
      serviceName: result.serviceName,
      referenceCode: result.referenceCode,
    });
    void this.notifier?.notifyOrder(orderId, {
      to: ['CLIENT', 'PARTNER', 'SPECIALIST', 'COUNSELOR'],
      text: 'The order has been given to a partner',
      body: 'Work starts at the scheduled time.',
      exceptUserId: actor.id,
    });
    return {
      orderId,
      partnerId: partnerProfileId ?? null,
      mode,
      offeredCount: 0,
    };
  }

  /** An Unassigned (held) order's next follow-up with the client: the day and slot staff will call them. */
  async setFollowUp(orderId: string, date: string, slot: string) {
    assertValidSchedule(date, slot);
    const followUpAt =
      slotWindow(new Date(`${date}T00:00:00.000Z`), slot)?.start ?? null;
    const updated = await this.prisma.order.updateMany({
      where: { id: orderId, orderStatus: OrderStatus.PENDING, isOnHold: true },
      data: { followUpAt },
    });
    if (updated.count === 0)
      throw new ConflictException(
        'Only an Unassigned order on hold has a follow-up time',
      );
    void this.notifier?.notifyOrder(orderId, {
      to: ['COUNSELOR'],
      text: 'Follow-up time set',
      body: `Next contact: ${date} (${slot})`,
    });
    return { orderId, followUpAt };
  }

  /** The order becomes this partner's and the work starts, exactly as when they accept it themselves; every other open offer is withdrawn. */
  private async giveToOne(
    tx: Prisma.TransactionClient,
    orderId: string,
    partnerId: string,
  ) {
    await tx.order.update({
      where: { id: orderId },
      // Given at once, a Hold order starts running: its hold is lifted with it.
      data: {
        partnerId,
        orderStatus: OrderStatus.IN_PROGRESS,
        ...acceptanceStamp(OrderStatus.PENDING, OrderStatus.IN_PROGRESS),
        isOnHold: false,
        holdReason: null,
        heldAt: null,
        followUpAt: null,
      },
    });
    await this.dispatch.closeOffersAfterAcceptance(tx, orderId, partnerId);
  }

  /** Same reasons automatic dispatch would skip a partner for. `null` means they may receive the order. */
  private blockedReason(
    partner: PartnerRow,
    clientUserId: string,
    isCustomService = false,
    globalDueLimit?: number,
  ): string | null {
    return partnerBlockedReason(
      partner,
      clientUserId,
      isCustomService,
      globalDueLimit,
    );
  }

  private async loadOrder(
    client: Prisma.TransactionClient | PrismaService,
    orderId: string,
  ) {
    const order = await client.order.findUnique({
      where: { id: orderId },
      select: {
        referenceCode: true,
        orderStatus: true,
        isOnHold: true,
        unservedAt: true,
        partnerId: true,
        arrivedAt: true,
        completedAt: true,
        serviceId: true,
        // Which of the two kinds the order is (docs/digital-service.md): only partners of that kind may take it.
        serviceKind: true,
        service: { select: { name: true } },
        client: { select: { userId: true } },
        bookingDetail: {
          select: {
            districtId: true,
            upazilaId: true,
            customServiceName: true,
            subServiceName: true,
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const detail = order.bookingDetail;
    return {
      referenceCode: order.referenceCode,
      orderStatus: order.orderStatus,
      isOnHold: order.isOnHold,
      unservedAt: order.unservedAt,
      partnerId: order.partnerId,
      arrivedAt: order.arrivedAt,
      completedAt: order.completedAt,
      serviceId: order.serviceId,
      serviceKind: order.serviceKind,
      // An admin's custom order is named by what the admin typed, not by the hidden service it hangs off.
      serviceName: detail?.customServiceName
        ? `${detail.customServiceName}: ${detail.subServiceName}`
        : order.service.name,
      // Nobody has a custom service switched on, so any available partner may take it.
      isCustomService: Boolean(detail?.customServiceName),
      clientUserId: order.client.userId,
      location: detail
        ? { districtId: detail.districtId, upazilaId: detail.upazilaId }
        : null,
    };
  }

  /** The assigned partner's open app hears about it at once. A failure here never undoes the assignment. */
  private notify(
    orderId: string,
    info: {
      partnerUserId: string;
      serviceName: string;
      referenceCode: string;
    },
  ) {
    try {
      this.events.publishToUser(info.partnerUserId, 'orderAssigned', {
        orderId,
        referenceCode: info.referenceCode,
        serviceName: info.serviceName,
      });
    } catch (error) {
      this.logger.warn(
        `Could not notify the partner about order ${orderId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
