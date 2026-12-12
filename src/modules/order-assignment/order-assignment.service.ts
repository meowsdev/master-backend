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

interface ProviderRow {
  id: string;
  isAvailable: boolean;
  isBlockedForNegative: boolean;
  user: {
    id: string;
    status: UserStatus;
    isRestricted: boolean;
    serviceAssignments: Array<{ id: string }>;
  };
}

/**
 * Staff send an order that no provider has taken to one chosen provider. The same rules as automatic dispatch
 * decide who may receive it (active, not restricted, not wallet-blocked, available, offers this service); only the
 * area check is left to the admin, who sees whether the provider covers the place and may send it anyway.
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

  /** Every provider with what stops them (if anything) and whether they cover this order's place. */
  async listAssignable(orderId: string) {
    const order = await this.loadOrder(this.prisma, orderId);
    // A running order nobody reached yet may go to another provider (reassign); its own provider is left out.
    const isReassign = order.orderStatus !== OrderStatus.PENDING;
    if (isReassign) {
      const block = reassignBlock(order);
      if (block) throw new ConflictException(block);
    }

    // A digital order goes to digital providers, a Home & Field order to Home & Field ones (owner, 2026-12-12).
    // Every provider who existed before the two kinds is HOME, so this list reads as it always did.
    const isDigitalOrder = order.serviceKind === ServiceKind.DIGITAL;
    const providers = await this.prisma.providerProfile.findMany({
      where: {
        kind: order.serviceKind,
        /*
         * A Home & Field order asks for accounts that are on the provider side right now, as it always has.
         * A digital order also lists someone whose provider side is approved but who is sitting on their customer
         * side (Switch Account): nothing about digital work needs them to be switched over, and waiting for them
         * to log in and switch would leave an order with nobody to give it to (owner, 2026-12-12).
         */
        ...(isDigitalOrder
          ? {
              OR: [
                { user: { role: UserRole.PROVIDER } },
                {
                  user: { role: UserRole.CUSTOMER },
                  kyc: { status: KycStatus.APPROVED },
                },
              ],
            }
          : { user: { role: UserRole.PROVIDER } }),
        ...(isReassign ? { id: { not: order.providerId } } : {}),
      },
      select: {
        id: true,
        companyName: true,
        // Staff see a "Permanent" tag on company employees (owner, 2026-12-09).
        isCompanyEmployee: true,
        rating: true,
        isAvailable: true,
        isBlockedForNegative: true,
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

    const rows = providers.map(
      ({ serviceAreas, orderOffers, rating, ...provider }) => {
        const blockedReason = this.blockedReason(
          provider,
          order.customerUserId,
          order.isCustomService,
        );
        // A digital provider works everywhere, so the order's place does not count for or against them.
        const isDigital = isDigitalOrder;
        const location = isDigital ? null : order.location;
        return {
          ...provider,
          rating: Number(rating),
          blockedReason,
          canAssign: blockedReason === null,
          coversUpazila:
            isDigital ||
            Boolean(
              location &&
              serviceAreas.some((area) => area.upazilaId === location.upazilaId),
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
   * OFFER (owner, 2026-12-08): no provider is chosen; the order goes out the system's way, to the next group of
   * providers (5 by default) at a time from the top of the ranking, the first to accept takes it, and if nobody does
   * the next group is asked. It starts a fresh round, so those asked before are asked again. ASSIGN: the order is the
   * chosen provider's at once.
   */
  async assign(
    actor: { id: string },
    orderId: string,
    providerProfileId: string | undefined,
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
    if (mode === 'ASSIGN' && !providerProfileId)
      throw new BadRequestException('Choose a provider to assign the order to');

    const result = await this.prisma.$transaction(async (tx) => {
      // The same lock automatic dispatch takes, so a wave and an admin cannot hand the order out at once.
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`,
      );
      const order = await this.loadOrder(tx, orderId);
      if (order.orderStatus !== OrderStatus.PENDING)
        throw new ConflictException(
          'This order is no longer waiting for a provider',
        );
      // Staff's Unassigned order has no visit yet; an unserved one keeps the day the customer chose.
      if (order.isOnHold && !order.unservedAt && !hasVisit)
        throw new BadRequestException(
          'Choose the visit day and time for this order first',
        );

      let provider: { id: string; user: { id: string } } | null = null;
      if (mode === 'ASSIGN') {
        const row = await tx.providerProfile.findUnique({
          where: { id: providerProfileId },
          select: {
            id: true,
            isAvailable: true,
            isBlockedForNegative: true,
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
        if (!row) throw new NotFoundException('Provider not found');
        const reason = this.blockedReason(
          row,
          order.customerUserId,
          order.isCustomService,
        );
        if (reason)
          throw new BadRequestException(
            `This provider cannot be given the order: ${reason}`,
          );
        provider = row;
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

      if (provider) {
        await this.giveToOne(tx, orderId, provider.id);
        await tx.orderAssignmentLog.create({
          data: { orderId, actorId: actor.id, providerId: provider.id, mode },
        });
      }
      return {
        providerUserId: provider?.user.id ?? null,
        serviceName: order.serviceName,
        referenceCode: order.referenceCode,
      };
    });

    if (mode === 'OFFER') {
      // The system's own waves (OrderDispatchService), started afresh; it tells the asked providers' apps itself.
      const offeredCount = await this.dispatch.dispatchNextWave(
        orderId,
        undefined,
        undefined,
        { freshRoundBy: actor.id },
      );
      if (offeredCount === 0) {
        throw new BadRequestException(
          'No provider can be offered this order now (nobody available offers this service in its area). Use Assign directly to choose one.',
        );
      }
      return { orderId, providerId: null, mode, offeredCount };
    }

    this.notify(orderId, {
      providerUserId: result.providerUserId!,
      serviceName: result.serviceName,
      referenceCode: result.referenceCode,
    });
    void this.notifier?.notifyOrder(orderId, {
      to: ['CUSTOMER', 'PROVIDER', 'TECHNICIAN', 'COUNSELOR'],
      text: 'অর্ডারটি প্রোভাইডারকে দেওয়া হয়েছে',
      body: 'নির্ধারিত সময়ে কাজ শুরু হবে।',
      exceptUserId: actor.id,
    });
    return {
      orderId,
      providerId: providerProfileId ?? null,
      mode,
      offeredCount: 0,
    };
  }

  /** An Unassigned (held) order's next follow-up with the customer: the day and slot staff will call them. */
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
      text: 'ফলো-আপের সময় ঠিক করা হয়েছে',
      body: `পরের যোগাযোগ: ${date} (${slot})`,
    });
    return { orderId, followUpAt };
  }

  /** The order becomes this provider's and the work starts, exactly as when they accept it themselves; every other open offer is withdrawn. */
  private async giveToOne(
    tx: Prisma.TransactionClient,
    orderId: string,
    providerId: string,
  ) {
    await tx.order.update({
      where: { id: orderId },
      // Given at once, a Hold order starts running: its hold is lifted with it.
      data: {
        providerId,
        orderStatus: OrderStatus.IN_PROGRESS,
        ...acceptanceStamp(OrderStatus.PENDING, OrderStatus.IN_PROGRESS),
        isOnHold: false,
        holdReason: null,
        heldAt: null,
        followUpAt: null,
      },
    });
    await this.dispatch.closeOffersAfterAcceptance(tx, orderId, providerId);
  }

  /** Same reasons automatic dispatch would skip a provider for. `null` means they may receive the order. */
  private blockedReason(
    provider: ProviderRow,
    customerUserId: string,
    isCustomService = false,
  ): string | null {
    if (provider.user.id === customerUserId)
      return 'This is the customer themselves';
    if (provider.user.status !== UserStatus.ACTIVE)
      return provider.user.status === UserStatus.BANNED
        ? 'Banned'
        : 'Blocked or inactive';
    if (provider.user.isRestricted) return 'Restricted from new orders';
    if (provider.isBlockedForNegative) return 'Wallet is negative';
    if (!provider.isAvailable) return 'Not available for orders';
    if (!isCustomService && provider.user.serviceAssignments.length === 0)
      return 'Does not offer this service';
    return null;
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
        providerId: true,
        arrivedAt: true,
        completedAt: true,
        serviceId: true,
        // Which of the two kinds the order is (docs/digital-service.md): only providers of that kind may take it.
        serviceKind: true,
        service: { select: { name: true } },
        customer: { select: { userId: true } },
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
      providerId: order.providerId,
      arrivedAt: order.arrivedAt,
      completedAt: order.completedAt,
      serviceId: order.serviceId,
      serviceKind: order.serviceKind,
      // An admin's custom order is named by what the admin typed, not by the hidden service it hangs off.
      serviceName: detail?.customServiceName
        ? `${detail.customServiceName}: ${detail.subServiceName}`
        : order.service.name,
      // Nobody has a custom service switched on, so any available provider may take it.
      isCustomService: Boolean(detail?.customServiceName),
      customerUserId: order.customer.userId,
      location: detail
        ? { districtId: detail.districtId, upazilaId: detail.upazilaId }
        : null,
    };
  }

  /** The assigned provider's open app hears about it at once. A failure here never undoes the assignment. */
  private notify(
    orderId: string,
    info: {
      providerUserId: string;
      serviceName: string;
      referenceCode: string;
    },
  ) {
    try {
      this.events.publishToUser(info.providerUserId, 'orderAssigned', {
        orderId,
        referenceCode: info.referenceCode,
        serviceName: info.serviceName,
      });
    } catch (error) {
      this.logger.warn(
        `Could not notify the provider about order ${orderId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
