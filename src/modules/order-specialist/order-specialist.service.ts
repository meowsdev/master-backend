import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { counselorMay } from '../auth/counselor-permissions';
import { OrderStatus, UserRole, UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import type { UserEventPublisher } from '../order-dispatch/user-events';

/** A specialist can only be put on an order that a partner has taken and that is not finished. */
const WORKABLE_STATUSES: OrderStatus[] = [
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PROGRESS,
];

interface Actor {
  id: string;
  role: UserRole;
}

/**
 * Which specialist works on an order. The partner who owns the order chooses among THEIR OWN specialists
 * (those whose partner agency is this partner); an admin may do the same for any order. A specialist of
 * another partner can never be put on someone else's order, whoever asks.
 */
@Injectable()
export class OrderSpecialistService {
  private readonly logger = new Logger(OrderSpecialistService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(USER_EVENT_PUBLISHER) private readonly events: UserEventPublisher,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /** The specialists that can be chosen for this order, with how many jobs each already has running. */
  async listForOrder(actor: Actor, orderId: string) {
    const order = await this.loadAuthorizedOrder(actor, orderId);
    const specialists = await this.prisma.specialistProfile.findMany({
      where: { partnerAgencyId: order.partnerId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            profilePhoto: true,
            status: true,
            role: true,
          },
        },
        _count: {
          select: {
            orders: { where: { orderStatus: { in: WORKABLE_STATUSES } } },
          },
        },
      },
    });

    return {
      currentSpecialistId: order.specialistId,
      specialists: specialists.map(({ user, _count, ...specialist }) => ({
        ...specialist,
        name: user.name,
        username: user.username,
        profilePhoto: user.profilePhoto,
        // A blocked or banned specialist cannot take work, so the screen greys them out; nor can one who is on their
        // client side right now (Switch Account), or who is this order's own client.
        isActive:
          user.status === UserStatus.ACTIVE &&
          user.role === UserRole.SPECIALIST &&
          user.id !== order.client.userId,
        activeJobs: _count.orders,
      })),
    };
  }

  async setSpecialist(
    actor: Actor,
    orderId: string,
    specialistId: string | null,
  ) {
    const order = await this.loadAuthorizedOrder(actor, orderId);
    if (!WORKABLE_STATUSES.includes(order.orderStatus)) {
      throw new ConflictException(
        'A specialist can only be assigned while the order is accepted or in progress',
      );
    }

    if (specialistId !== null) {
      const specialist = await this.prisma.specialistProfile.findUnique({
        where: { id: specialistId },
        select: {
          id: true,
          partnerAgencyId: true,
          user: { select: { id: true, status: true, role: true } },
        },
      });
      if (!specialist) throw new NotFoundException('Specialist not found');
      if (specialist.partnerAgencyId !== order.partnerId)
        throw new BadRequestException(
          'This specialist does not work for the partner of this order',
        );
      if (specialist.user.status !== UserStatus.ACTIVE)
        throw new BadRequestException(
          'This specialist is blocked and cannot take work',
        );
      // Their own order (placed from their client side) is never theirs to work on.
      if (specialist.user.id === order.client.userId)
        throw new BadRequestException(
          'This specialist is the client of this order and cannot work on it',
        );
      if (specialist.user.role !== UserRole.SPECIALIST)
        throw new BadRequestException(
          'This specialist is on another account side right now (Switch Account) and cannot take work',
        );
    }

    await this.prisma.order.update({
      where: { id: orderId },
      data: { specialistId },
    });
    await this.notifySpecialists(orderId, order.specialistId, specialistId);
    return { orderId, specialistId };
  }

  /**
   * Tells the specialists' open apps at once: the new one gets `jobAssigned`, the one taken off (or replaced)
   * gets `jobUnassigned`. A failure here never undoes the change: their job list still picks it up on its
   * next refresh.
   */
  private async notifySpecialists(
    orderId: string,
    previousId: string | null,
    nextId: string | null,
  ) {
    if (previousId === nextId) return;
    try {
      const ids = [previousId, nextId].filter((id): id is string =>
        Boolean(id),
      );
      const [order, specialists] = await Promise.all([
        this.prisma.order.findUnique({
          where: { id: orderId },
          select: { referenceCode: true, service: { select: { name: true } } },
        }),
        this.prisma.specialistProfile.findMany({
          where: { id: { in: ids } },
          select: { id: true, userId: true },
        }),
      ]);
      const payload = {
        orderId,
        referenceCode: order?.referenceCode ?? null,
        serviceName: order?.service?.name ?? null,
      };
      const userOf = (id: string | null) =>
        specialists.find((specialist) => specialist.id === id)?.userId;

      const nextUserId = userOf(nextId);
      if (nextUserId)
        this.events.publishToUser(nextUserId, 'jobAssigned', payload);
      const previousUserId = userOf(previousId);
      if (previousUserId)
        this.events.publishToUser(previousUserId, 'jobUnassigned', payload);
      if (nextUserId)
        void this.notifier?.notifyUsers(orderId, [nextUserId], {
          text: 'This job has been given to you',
          body: 'Arrive at the scheduled time.',
        });
      if (previousUserId)
        void this.notifier?.notifyUsers(orderId, [previousUserId], {
          text: 'This job is no longer yours',
          body: 'It has been given to someone else.',
        });
      void this.notifier?.notifyOrder(orderId, {
        to: ['CLIENT', 'COUNSELOR'],
        text: nextId
          ? 'A specialist has been assigned'
          : 'The specialist was removed',
      });
    } catch (error) {
      this.logger.warn(
        `Could not notify specialists about order ${orderId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** The order must exist and the actor must be its partner (or an admin). Everyone else is turned away. */
  private async loadAuthorizedOrder(actor: Actor, orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        partnerId: true,
        specialistId: true,
        orderStatus: true,
        partner: { select: { userId: true } },
        client: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    const isAdmin =
      actor.role === UserRole.ADMIN ||
      counselorMay(actor.role, 'canManageSpecialists');
    const isOwnerPartner =
      actor.role === UserRole.PARTNER && order.partner.userId === actor.id;
    if (!isAdmin && !isOwnerPartner)
      throw new ForbiddenException(
        'Only the partner of this order can choose its specialist',
      );
    return order;
  }
}
