import { Injectable } from '@nestjs/common';
import { MessageType, OrderStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { isOrderStaff } from '../auth/role-policy';

/** What a new message's alert says (socket `chatNotification`): enough to show a toast and open the chat. */
export interface ChatNotification {
  messageId: string;
  conversationId: string;
  orderId: string | null;
  orderRef: string | null;
  serviceName: string | null;
  senderId: string;
  senderName: string | null;
  senderRole: string | null;
  type: MessageType;
  preview: string;
  createdAt: Date;
}

export interface UnreadSummary {
  /** Per order tab: how many messages from others came after lastReadAt (null: never opened). */
  orders: Record<string, { count: number; lastReadAt: Date | null }>;
  total: number;
}

interface NotifiableMessage {
  id: string;
  sessionId: string;
  orderId: string | null;
  senderId: string;
  text: string | null;
  type: MessageType;
  createdAt: Date;
  sender?: {
    name?: string | null;
    displayName?: string | null;
    role?: string | null;
  } | null;
}

const PREVIEW_BY_TYPE: Partial<Record<MessageType, string>> = {
  [MessageType.AUDIO]: '🎤 Voice message',
  [MessageType.IMAGE]: '📷 Photo',
  [MessageType.VIDEO]: '🎬 Video',
  [MessageType.FILE]: '📎 File',
  [MessageType.OFFER]: 'New offer',
};

/*
 * Who is in a chat, how far each of them has read it, and what a new message's alert says.
 *
 * Members of an order tab: the client, the order's partner and specialist, and the staff (admin, manager,
 * counselor) who joined the chat by opening it (the owner's rule). Other partners who once had an order in the same
 * conversation are not members of this tab. Unread is per person (ChatReadMark), so one person reading a group chat
 * does not clear it for the others.
 */
@Injectable()
export class ChatReadService {
  constructor(private readonly prisma: PrismaService) {}

  async members(sessionId: string, orderId: string | null): Promise<string[]> {
    const session = await this.prisma.chatSession.findUnique({
      where: { id: sessionId },
      select: {
        clientId: true,
        partnerId: true,
        counselorId: true,
        participants: {
          where: { isActive: true },
          select: { userId: true, user: { select: { role: true } } },
        },
      },
    });
    if (!session) return [];

    const ids = new Set<string>([session.clientId]);
    if (orderId) {
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: {
          orderStatus: true,
          partner: { select: { userId: true } },
          specialist: { select: { userId: true } },
        },
      });
      // A pending order's partner is only a stand-in (an Unassigned hold order chats before anyone has it): not told.
      const hasRealPartner = order?.orderStatus !== OrderStatus.PENDING;
      if (hasRealPartner && order?.partner?.userId)
        ids.add(order.partner.userId);
      if (hasRealPartner && order?.specialist?.userId)
        ids.add(order.specialist.userId);
      for (const participant of session.participants) {
        if (isOrderStaff(participant.user?.role)) ids.add(participant.userId);
      }
    } else {
      if (session.partnerId) ids.add(session.partnerId);
      if (session.counselorId) ids.add(session.counselorId);
      for (const participant of session.participants)
        ids.add(participant.userId);
    }
    return [...ids];
  }

  /**
   * This person has seen the tab up to `at` (now). Only ever moves forward, whatever order two marks arrive in.
   * Stored in UTC like every Prisma write (the column has no time zone; the database's own may be Asia/Dhaka).
   */
  async markRead(
    userId: string,
    sessionId: string,
    orderId: string | null | undefined,
    at = new Date(),
  ) {
    const orderKey = orderId ?? '';
    await this.prisma.$executeRaw`
      INSERT INTO "ChatReadMark" ("id", "userId", "sessionId", "orderKey", "lastReadAt", "updatedAt")
      VALUES (gen_random_uuid()::text, ${userId}, ${sessionId}, ${orderKey}, (${at}::timestamptz AT TIME ZONE 'UTC'), (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))
      ON CONFLICT ("userId", "sessionId", "orderKey")
      DO UPDATE SET "lastReadAt" = GREATEST("ChatReadMark"."lastReadAt", EXCLUDED."lastReadAt"), "updatedAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`;
  }

  /** Unread messages of every order tab this person is in (client, partner, specialist, or staff who joined). */
  async unread(
    userId: string,
    role: string | null | undefined,
  ): Promise<UnreadSummary> {
    const isStaff = isOrderStaff(role);
    const rows = await this.prisma.$queryRaw<
      Array<{ orderId: string; count: number; lastReadAt: Date | null }>
    >`
      SELECT m."orderId" AS "orderId", COUNT(*)::int AS "count", MAX(r."lastReadAt") AS "lastReadAt"
      FROM "Message" m
      LEFT JOIN "ChatReadMark" r
        ON r."userId" = ${userId} AND r."sessionId" = m."sessionId" AND r."orderKey" = m."orderId"
      WHERE m."orderId" IS NOT NULL
        AND m."senderId" <> ${userId}
        AND m."isDeleted" = false
        AND (r."lastReadAt" IS NULL OR m."createdAt" > r."lastReadAt")
        AND (
          m."sessionId" IN (SELECT s."id" FROM "ChatSession" s WHERE s."clientId" = ${userId})
          OR m."orderId" IN (
            SELECT o."id" FROM "Order" o JOIN "PartnerProfile" pp ON pp."id" = o."partnerId" WHERE pp."userId" = ${userId}
          )
          OR m."orderId" IN (
            SELECT o."id" FROM "Order" o JOIN "SpecialistProfile" tp ON tp."id" = o."specialistId" WHERE tp."userId" = ${userId}
          )
          OR (${isStaff} AND EXISTS (
            SELECT 1 FROM "ChatParticipant" p
            WHERE p."sessionId" = m."sessionId" AND p."userId" = ${userId} AND p."isActive" = true AND m."createdAt" >= p."joinedAt"
          ))
        )
      GROUP BY m."orderId"`;

    const orders: UnreadSummary['orders'] = {};
    let total = 0;
    for (const row of rows) {
      orders[row.orderId] = { count: row.count, lastReadAt: row.lastReadAt };
      total += row.count;
    }
    return { orders, total };
  }

  /** The alert for a new message: who wrote, in which order, and a short preview. */
  async notificationFor(message: NotifiableMessage): Promise<ChatNotification> {
    const order = message.orderId
      ? await this.prisma.order.findUnique({
          where: { id: message.orderId },
          select: {
            referenceCode: true,
            service: {
              select: { name: true, category: { select: { name: true } } },
            },
          },
        })
      : null;
    const text = message.text?.trim() ?? '';
    const preview =
      PREVIEW_BY_TYPE[message.type] ??
      (text.length > 120 ? `${text.slice(0, 117)}...` : text);
    return {
      messageId: message.id,
      conversationId: message.sessionId,
      orderId: message.orderId,
      orderRef: order?.referenceCode ?? null,
      serviceName:
        order?.service?.category?.name ?? order?.service?.name ?? null,
      senderId: message.senderId,
      senderName: message.sender?.displayName ?? message.sender?.name ?? null,
      senderRole: message.sender?.role ?? null,
      type: message.type,
      preview,
      createdAt: message.createdAt,
    };
  }
}
