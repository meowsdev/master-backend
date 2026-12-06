import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { isOrderStaff } from '../../auth/role-policy';
import { isOrderChatOpen } from '../../chat/order-chat-policy';
import { CallScopeAccess, CallScopeResolver, CallUser } from '../call.types';

/** Mesh WebRTC: every person sends to every other, so a group call stays small. */
const ORDER_CALL_MAX = 6;

/*
 * Group call inside an order's chat tab. Same people and same rule as the chat itself:
 * - may call / join: the order's customer, provider and technician, and order staff (admin, manager, support, HR,
 *   counselor), while the order's chat is open (isOrderChatOpen: accepted, in progress, or an open revision);
 * - rings: the customer, provider and technician, and the staff who joined this chat (as ChatReadService.members).
 */
@Injectable()
export class OrderCallScope implements CallScopeResolver {
  readonly scope = 'ORDER' as const;
  readonly mode = 'GROUP' as const;

  constructor(private readonly prisma: PrismaService) {}

  async resolve(user: CallUser, orderId: string): Promise<CallScopeAccess> {
    const [order, me] = await Promise.all([
      this.prisma.order.findUnique({
        where: { id: orderId },
        select: {
          referenceCode: true,
          orderStatus: true,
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

    const handlers = [
      order.customer?.userId,
      order.provider?.userId,
      order.technician?.userId,
    ].filter((id): id is string => Boolean(id));
    if (!handlers.includes(user.id) && !isOrderStaff(user.role)) {
      throw new ForbiddenException('You are not part of this order');
    }
    if (!isOrderChatOpen(order)) {
      throw new BadRequestException(
        'কল শুধু চলমান অর্ডারে করা যায় (চ্যাট খোলা থাকলে)',
      );
    }

    const ring = new Set(handlers);
    // Staff who joined this order's chat ring too, like they get its messages.
    const session = order.service?.categoryId
      ? await this.prisma.chatSession.findUnique({
          where: {
            customerProfileId_categoryId: {
              customerProfileId: order.customerId,
              categoryId: order.service.categoryId,
            },
          },
          select: {
            participants: {
              where: { isActive: true },
              select: { userId: true, user: { select: { role: true } } },
            },
          },
        })
      : null;
    for (const participant of session?.participants ?? []) {
      if (isOrderStaff(participant.user?.role)) ring.add(participant.userId);
    }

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
}
