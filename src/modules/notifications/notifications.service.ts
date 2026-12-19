import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { UserEventPublisher } from '../order-dispatch/user-events';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import type { UserPresence } from '../chat/user-presence';
import { USER_PRESENCE } from '../chat/user-presence';
import type { PushSender } from '../push/push-sender';
import { PUSH_SENDER } from '../push/push-sender';

/** Live event to the person's open apps: one new notification (popup + the bell's count). */
export const NOTIFICATION_EVENT = 'notification';

/** The kinds in use. A new one needs no migration: the column is a plain string. */
export type NotificationType =
  'STATUS_REQUEST' | 'WITHDRAWAL' | 'ORDER' | 'PAYMENT' | 'KYC' | 'INFO';

export interface NewNotification {
  userId: string;
  type: NotificationType;
  /** The one line shown in the list and in the popup. */
  title: string;
  /** The rest (a note or a reason), when there is any. */
  body?: string | null;
  /** The order to open when it is clicked. */
  orderId?: string | null;
}

const PAGE_SIZE = 30;
const MAX_TITLE = 160;

/**
 * News for one person, kept with its own read mark: an order request answered, a withdrawal paid, and anything
 * else worth telling them. These used to be written into the member's Support chat (owner, 2026-12-10: Support is
 * for talking to a person, not for the system's notices).
 *
 * Sending is best effort: it runs after whatever raised it was already saved, so a failure here is logged and
 * never undoes or blocks an order, a payment or a withdrawal.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(USER_EVENT_PUBLISHER)
    private readonly events?: UserEventPublisher,
    @Optional()
    @Inject(USER_PRESENCE)
    private readonly presence?: UserPresence,
    @Optional()
    @Inject(PUSH_SENDER)
    private readonly push?: PushSender,
  ) {}

  /** Writes one notification and tells the person's open apps. Never throws. */
  async notify(input: NewNotification) {
    try {
      const created = await this.prisma.notification.create({
        data: {
          userId: input.userId,
          type: input.type,
          title: input.title.slice(0, MAX_TITLE),
          body: input.body?.trim() || null,
          orderId: input.orderId ?? null,
        },
        select: {
          id: true,
          type: true,
          title: true,
          body: true,
          orderId: true,
          createdAt: true,
        },
      });
      this.events?.publishToUser(input.userId, NOTIFICATION_EVENT, created);
      /*
       * With no app open there is nobody to hear that event, so the browser itself is asked to show it (push).
       * An open app is deliberately left out: it already shows the popup and rings, and a push as well would
       * be the same news twice.
       */
      if (!this.presence?.isUserOnline(input.userId))
        void this.push?.sendToUser(input.userId, {
          title: created.title,
          body: created.body ?? undefined,
          tag: `notification-${created.id}`,
        });
      return created;
    } catch (error) {
      this.logger.warn(
        `Notification not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** The newest first, a page at a time, with the unread count beside them. */
  async list(userId: string, before?: string) {
    const [items, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where: {
          userId,
          ...(before ? { createdAt: { lt: new Date(before) } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: PAGE_SIZE + 1,
        select: {
          id: true,
          type: true,
          title: true,
          body: true,
          orderId: true,
          readAt: true,
          createdAt: true,
          order: { select: { referenceCode: true } },
        },
      }),
      this.unreadCount(userId),
    ]);
    const hasMore = items.length > PAGE_SIZE;
    return {
      items: hasMore ? items.slice(0, PAGE_SIZE) : items,
      hasMore,
      unreadCount,
    };
  }

  unreadCount(userId: string) {
    return this.prisma.notification.count({ where: { userId, readAt: null } });
  }

  /** One notification read (opening what it points at marks it too). Only the owner's own. */
  async markRead(userId: string, id: string) {
    await this.prisma.notification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { unreadCount: await this.unreadCount(userId) };
  }

  /** The "Mark all read" button. */
  async markAllRead(userId: string) {
    await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { unreadCount: 0 };
  }

  /** Every notification about this order read: the person opened the order itself. */
  async markOrderRead(userId: string, orderId: string) {
    await this.prisma.notification.updateMany({
      where: { userId, orderId, readAt: null },
      data: { readAt: new Date() },
    });
    return { unreadCount: await this.unreadCount(userId) };
  }
}
