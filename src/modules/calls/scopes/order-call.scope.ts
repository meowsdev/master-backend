import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { isOrderStaff } from '../../auth/role-policy';
import { MessageType, OrderStatus } from '@prisma/client';
import { isOrderChatOpen } from '../../chat/order-chat-policy';
import { ChatGateway } from '../../chat/chat.gateway';
import { ChatReadService } from '../../chat/chat-read.service';
import {
  SENDER_SELECT,
  withSenderDisplayName,
} from '../../chat/message-sender';
import { CallScopeAccess, CallScopeResolver, CallUser } from '../call.types';
import { CallLog, callLogPreview, callLogText } from '../call-log';

/** Mesh WebRTC: every person sends to every other, so a group call stays small. */
const ORDER_CALL_MAX = 6;

/*
 * Group call inside an order's chat tab. Same people and same rule as the chat itself:
 * - may call / join: the order's customer, provider and technician, and order staff (admin, manager, support, HR,
 *   counselor), while the order's chat is open (isOrderChatOpen: accepted, in progress, or an open revision);
 * - rings: the customer, provider and technician only. Staff never ring: they watch every running order call
 *   (canWatchAll → the "In call" badge on each order card) and join from the order.
 */
@Injectable()
export class OrderCallScope implements CallScopeResolver {
  readonly scope = 'ORDER' as const;
  readonly mode = 'GROUP' as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly chatGateway: ChatGateway,
    private readonly reads: ChatReadService,
  ) {}

  canWatchAll(user: CallUser) {
    return isOrderStaff(user.role);
  }

  async resolve(user: CallUser, orderId: string): Promise<CallScopeAccess> {
    const [order, me] = await Promise.all([
      this.prisma.order.findUnique({
        where: { id: orderId },
        select: {
          referenceCode: true,
          orderStatus: true,
          isOnHold: true,
          unservedAt: true,
          customerId: true,
          revisions: { select: { revisionStatus: true } },
          customer: { select: { userId: true } },
          provider: { select: { userId: true } },
          technician: { select: { userId: true } },
          service: {
            select: {
              name: true,
              categoryId: true,
              category: { select: { name: true } },
            },
          },
        },
      }),
      this.prisma.user.findUnique({
        where: { id: user.id },
        select: { profilePhoto: true },
      }),
    ]);
    if (!order) throw new NotFoundException('Order not found');

    // A pending order's provider is only a stand-in (an Unassigned hold order can be called before anyone has it):
    // only the customer and staff are in that call.
    const hasRealProvider = order.orderStatus !== OrderStatus.PENDING;
    const handlers = [
      order.customer?.userId,
      hasRealProvider ? order.provider?.userId : null,
      hasRealProvider ? order.technician?.userId : null,
    ].filter((id): id is string => Boolean(id));
    if (!handlers.includes(user.id) && !isOrderStaff(user.role)) {
      throw new ForbiddenException('You are not part of this order');
    }
    if (!isOrderChatOpen(order)) {
      throw new BadRequestException(
        'কল শুধু চলমান অর্ডারে করা যায় (চ্যাট খোলা থাকলে)',
      );
    }

    // Only the order's own people ring. Staff (admin, manager, support...) never ring: they see "In call" on the
    // order cards (CallService.activeList) and join from inside the order when they want.
    const ring = new Set(handlers);

    const serviceName =
      order.service?.category?.name ?? order.service?.name ?? null;
    return {
      ringUserIds: [...ring],
      title:
        [order.referenceCode ? `#${order.referenceCode}` : null, serviceName]
          .filter(Boolean)
          .join(' · ') || 'Order call',
      maxParticipants: ORDER_CALL_MAX,
      displayName: user.name?.trim() || 'User',
      displayPhoto: me?.profilePhoto ?? null,
    };
  }

  /**
   * The call's history line in the order's tab: a SYSTEM message (its JSON in the text, call-log.ts) from the caller.
   * Those who were in the call have it marked read; the order's own people who missed it get the chat alert (staff do
   * not: they never ring).
   */
  async recordCall(orderId: string, log: CallLog): Promise<void> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { customerId: true, service: { select: { categoryId: true } } },
    });
    const categoryId = order?.service?.categoryId;
    if (!order || !categoryId) return;
    const session = await this.prisma.chatSession.findUnique({
      where: {
        customerProfileId_categoryId: {
          customerProfileId: order.customerId,
          categoryId,
        },
      },
      select: { id: true },
    });
    if (!session) return;

    const saved = await this.prisma.message.create({
      data: {
        sessionId: session.id,
        orderId,
        senderId: log.caller.userId,
        text: callLogText(log),
        type: MessageType.SYSTEM,
        isSend: true,
      },
      include: { sender: { select: SENDER_SELECT } },
    });
    await this.prisma.chatSession.update({
      where: { id: session.id },
      data: { updatedAt: new Date() },
    });
    const message = withSenderDisplayName(saved);

    const wasIn = new Set(log.joined.map((person) => person.userId));
    for (const userId of wasIn)
      await this.reads.markRead(userId, session.id, orderId, saved.createdAt);

    const members = await this.reads.members(session.id, orderId);
    const alert = {
      ...(await this.reads.notificationFor(message)),
      preview: callLogPreview(log),
    };
    // Staff never ring for order calls, so a "missed call" alert would be noise for them: they only get the line.
    const staff = new Set(
      (
        await this.prisma.user.findMany({
          where: { id: { in: members } },
          select: { id: true, role: true },
        })
      )
        .filter((person) => isOrderStaff(person.role))
        .map((person) => person.id),
    );
    for (const memberId of members) {
      this.chatGateway.publishToUser(memberId, 'conversationUpdated', {
        sessionId: session.id,
        message,
      });
      if (!wasIn.has(memberId) && !staff.has(memberId))
        this.chatGateway.publishToUser(memberId, 'chatNotification', alert);
    }
  }
}
