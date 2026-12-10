import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  NotificationsService,
  NotificationType,
} from './notifications.service';

/** Who on an order can be told. */
export type OrderRecipient =
  'CUSTOMER' | 'PROVIDER' | 'TECHNICIAN' | 'COUNSELOR';

/** Everyone on the order (the counselor included). */
export const ORDER_EVERYONE: OrderRecipient[] = [
  'CUSTOMER',
  'PROVIDER',
  'TECHNICIAN',
  'COUNSELOR',
];
/** The ones doing the work. */
export const ORDER_WORKERS: OrderRecipient[] = ['PROVIDER', 'TECHNICIAN'];

export interface OrderNotice {
  /** Who gets it. */
  to: OrderRecipient[];
  /** What happened, in a few words; the order's number is put in front. */
  text: string;
  /** The line under it, when there is more to say. */
  body?: string | null;
  /** The person who did it: they already know, so they are left out. */
  exceptUserId?: string | null;
  /** More people to leave out, e.g. one already told by their own request's answer. */
  skipUserIds?: Array<string | null | undefined>;
  type?: NotificationType;
}

/**
 * Tells the people on an order what just happened, in their bell (owner, 2026-12-10: nearly every action should
 * reach whoever it concerns — customer, provider, technician, counselor).
 *
 * Best effort, like every other notification: it runs after the action is saved, and a failure here is logged and
 * never undoes or blocks an order, a payment or a chat.
 */
@Injectable()
export class OrderNotifierService {
  private readonly logger = new Logger(OrderNotifierService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async notifyOrder(orderId: string, notice: OrderNotice) {
    try {
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: {
          referenceCode: true,
          counselorId: true,
          customer: { select: { userId: true } },
          provider: { select: { userId: true } },
          technician: { select: { userId: true } },
        },
      });
      if (!order) return;
      const byRole: Record<OrderRecipient, string | null | undefined> = {
        CUSTOMER: order.customer?.userId,
        PROVIDER: order.provider?.userId,
        TECHNICIAN: order.technician?.userId,
        COUNSELOR: order.counselorId,
      };
      const userIds = new Set(
        notice.to
          .map((role) => byRole[role])
          .filter((id): id is string => Boolean(id)),
      );
      if (notice.exceptUserId) userIds.delete(notice.exceptUserId);
      for (const skip of notice.skipUserIds ?? [])
        if (skip) userIds.delete(skip);
      const title = `অর্ডার #${order.referenceCode}: ${notice.text}`;
      for (const userId of userIds)
        await this.notifications.notify({
          userId,
          type: notice.type ?? 'ORDER',
          title,
          body: notice.body ?? null,
          orderId,
        });
    } catch (error) {
      this.logger.warn(
        `Order notice not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * People who are not on the order yet (a provider being offered it, a technician just taken off it): told by id,
   * with the order's number in front, so the bell row still opens the order.
   */
  async notifyUsers(
    orderId: string,
    userIds: Array<string | null | undefined>,
    notice: {
      text: string;
      body?: string | null;
      exceptUserId?: string | null;
      type?: NotificationType;
    },
  ) {
    try {
      const ids = new Set(userIds.filter((id): id is string => Boolean(id)));
      if (notice.exceptUserId) ids.delete(notice.exceptUserId);
      if (ids.size === 0) return;
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: { referenceCode: true },
      });
      if (!order) return;
      for (const userId of ids)
        await this.notifications.notify({
          userId,
          type: notice.type ?? 'ORDER',
          title: `অর্ডার #${order.referenceCode}: ${notice.text}`,
          body: notice.body ?? null,
          orderId,
        });
    } catch (error) {
      this.logger.warn(
        `Order notice not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Everyone on the order but the one who did it. */
  notifyOthers(
    orderId: string,
    text: string,
    actorUserId?: string | null,
    body?: string | null,
  ) {
    return this.notifyOrder(orderId, {
      to: ORDER_EVERYONE,
      text,
      body,
      exceptUserId: actorUserId,
    });
  }
}
