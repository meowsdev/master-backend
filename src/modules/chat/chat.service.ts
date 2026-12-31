import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { SendMessageDto } from './dto/send-message.dto';
import { MessageType, Prisma, UserRole } from '@prisma/client';
import {
  isOrderChatOpen,
  isUnassignedHold,
  canWriteWithoutAnOrder,
} from './order-chat-policy';
import {
  assertNoPhoneNumber,
  canSeeContactDetails,
} from '../../common/contact-privacy';
import { SENDER_SELECT, withSenderDisplayName } from './message-sender';
import { PrismaService } from '../../prisma/prisma.service';
import { CATEGORY_CHAT } from './category-chat';
import { isOrderStaff } from '../auth/role-policy';
import {
  ChatBookingService,
  type InChatBookingInput,
} from './chat-booking.service';
import { ChatSessionService } from './chat-session.service';
import { isVoiceMessageUrl } from '../uploads/voice-message';
import { isChatImageUrl } from '../uploads/chat-image';

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bookingService: ChatBookingService,
    private readonly sessionService: ChatSessionService,
  ) {}

  async getOrCreateConversation(data: {
    serviceId: string;
    clientProfileId: string;
    partnerId?: string;
  }) {
    return this.sessionService.getOrCreateConversation(data);
  }

  async setCounselorOnlineStatus(userId: string, isOnline: boolean) {
    return this.sessionService.setCounselorOnlineStatus(userId, isOnline);
  }

  async addParticipant(sessionId: string, userId: string) {
    return this.sessionService.addParticipant(sessionId, userId);
  }

  async leaveConversation(sessionId: string, userId: string) {
    return this.sessionService.leaveConversation(sessionId, userId);
  }

  async createInChatBooking(userId: string, data: InChatBookingInput) {
    return this.bookingService.createInChatBooking(userId, data);
  }

  async assignPartnerToConversation(
    conversationId: string,
    partnerIdentifier: string,
    assignedByUserId: string,
  ) {
    return this.bookingService.assignPartnerToConversation(
      conversationId,
      partnerIdentifier,
      assignedByUserId,
    );
  }

  async saveMessage(senderId: string, dto: SendMessageDto) {
    const conversationId = dto.conversationId || dto.sessionId;
    if (!conversationId) {
      throw new BadRequestException('Conversation ID is required');
    }

    return this.prisma.$transaction(async (tx) => {
      const conversation = await tx.chatSession.findUnique({
        where: {
          id: conversationId,
        },
        select: {
          id: true,
          categoryId: true,
          clientProfileId: true,
          directPartnerId: true,
        },
      });

      if (!conversation) {
        throw new NotFoundException('Conversation not found');
      }

      // A client's own thread with one partner, from the Inbox: it holds no orders at all, so a message in
      // it never names one (owner, 2026-12-31).
      const isDirectThread = conversation.directPartnerId !== CATEGORY_CHAT;
      if (isDirectThread && dto.orderId) {
        throw new BadRequestException('This chat has no orders in it');
      }

      const orderTab = dto.orderId
        ? await this.assertOrderTabIsOpen(tx, conversation, dto.orderId)
        : null;

      const sender = await tx.user.findUnique({
        where: {
          id: senderId,
        },
        select: {
          role: true,
          status: true,
        },
      });

      if (!sender || sender.status !== 'ACTIVE') {
        throw new ForbiddenException('Sender is not allowed');
      }

      // An Unassigned (hold) order is the client's and the office's only: its partner is just a stand-in.
      if (
        orderTab &&
        isUnassignedHold(orderTab) &&
        (sender.role === UserRole.PARTNER ||
          sender.role === UserRole.SPECIALIST)
      ) {
        throw new ForbiddenException('This order has no partner yet');
      }

      if (!dto.orderId && !canWriteWithoutAnOrder(sender.role, isDirectThread)) {
        throw new ForbiddenException(
          'Open an order to chat. For anything else, use the Support chat.',
        );
      }

      // Clients, partners and specialists cannot hand each other a phone number through the chat.
      if (!canSeeContactDetails(sender.role)) assertNoPhoneNumber(dto.text);

      if (dto.type === MessageType.SYSTEM) {
        throw new ForbiddenException('SYSTEM messages cannot be sent by users');
      }

      if (
        dto.type === MessageType.OFFER &&
        sender.role !== UserRole.PARTNER &&
        sender.role !== UserRole.COUNSELOR &&
        sender.role !== UserRole.ADMIN &&
        sender.role !== UserRole.MANAGER
      ) {
        throw new ForbiddenException(
          'Only partners, counselors, or admins can send offers',
        );
      }

      const messageType = dto.type ?? MessageType.TEXT;
      const text = dto.text?.trim() || null;
      const fileUrl = dto.fileUrl?.trim() || null;

      if (messageType === MessageType.TEXT && !text) {
        throw new BadRequestException('Text is required');
      }

      const fileTypes: MessageType[] = [
        MessageType.IMAGE,
        MessageType.VIDEO,
        MessageType.AUDIO,
        MessageType.FILE,
      ];

      if (fileTypes.includes(messageType) && !fileUrl) {
        throw new BadRequestException(
          `File URL is required for ${messageType} messages`,
        );
      }

      // A voice message plays only from our own upload (POST /uploads/voice-message).
      if (messageType === MessageType.AUDIO && !isVoiceMessageUrl(fileUrl)) {
        throw new BadRequestException(
          'Voice message could not be sent. Record it again.',
        );
      }

      // A photo shows only from our own upload (POST /uploads/chat-image).
      if (messageType === MessageType.IMAGE && !isChatImageUrl(fileUrl)) {
        throw new BadRequestException(
          'Photo could not be sent. Choose it again.',
        );
      }

      const message = await tx.message.create({
        data: {
          sessionId: conversationId,
          orderId: dto.orderId ?? null,
          senderId,
          text,
          fileUrl,
          type: messageType,
          isSend: true,
          isRead: false,
        },
        include: {
          sender: { select: SENDER_SELECT },
        },
      });

      await tx.chatSession.update({
        where: {
          id: conversationId,
        },
        data: {
          updatedAt: new Date(),
        },
      });

      return withSenderDisplayName(message);
    });
  }

  /** An order tab only belongs to its own client's chat of the same main service, and closes with the order. */
  private async assertOrderTabIsOpen(
    tx: Prisma.TransactionClient,
    conversation: { categoryId: string; clientProfileId: string },
    orderId: string,
  ) {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: {
        clientId: true,
        orderStatus: true,
        isOnHold: true,
        unservedAt: true,
        service: { select: { categoryId: true } },
        revisions: { select: { revisionStatus: true } },
      },
    });
    if (
      !order ||
      order.clientId !== conversation.clientProfileId ||
      order.service.categoryId !== conversation.categoryId
    ) {
      throw new NotFoundException('Order not found in this conversation');
    }
    if (!isOrderChatOpen(order)) {
      throw new ForbiddenException(
        'This order is closed. Request a revision within 7 days of completion to chat again.',
      );
    }
    return order;
  }

  /**
   * `orderId` omitted: every message of the conversation.
   * `orderId = 'general'`: only the General Chat tab. A uuid: only that order's tab.
   */
  async getMessages(
    sessionId: string,
    limit = 50,
    offset = 0,
    currentUserId?: string,
    orderId?: string,
    /** Paging (scrolling up): only messages older than this one. Without it: the newest, as before. */
    before?: string,
  ) {
    const tabFilter =
      orderId === undefined
        ? {}
        : { orderId: orderId === 'general' ? null : orderId };

    if (currentUserId) {
      // Auto-mark incoming unread messages as read in the database
      await this.prisma.message.updateMany({
        where: {
          sessionId,
          ...tabFilter,
          senderId: { not: currentUserId },
          isRead: false,
        },
        data: {
          isRead: true,
        },
      });
    }

    const cursor = before
      ? await this.prisma.message.findFirst({
          where: { id: before, sessionId },
          select: { id: true, createdAt: true },
        })
      : null;
    // An unknown cursor (deleted, or from another chat) means nothing older can be found.
    if (before && !cursor) return [];
    const messages = await this.prisma.message.findMany({
      where: {
        sessionId,
        isDeleted: false,
        ...tabFilter,
        // Older than the cursor; the id breaks a tie between messages of the same moment.
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: cursor
        ? [{ createdAt: 'desc' }, { id: 'desc' }]
        : { createdAt: 'desc' },
      take: limit,
      skip: cursor ? 0 : offset,
      include: {
        sender: { select: SENDER_SELECT },
      },
    });
    return messages.map(withSenderDisplayName);
  }

  async markConversationAsRead(userId: string, conversationId: string) {
    const updated = await this.prisma.message.updateMany({
      where: {
        sessionId: conversationId,
        senderId: { not: userId },
        isRead: false,
      },
      data: {
        isRead: true,
      },
    });
    return { success: true, count: updated.count, conversationId };
  }

  /**
   * Someone's conversations. `kind` says which of the two kinds of row (see category-chat.ts): SERVICE is
   * the chats a main service's orders are tabs inside -- the only kind there was, and still the default --
   * and DIRECT is the Inbox's own threads, one per partner.
   *
   * **Every staff member monitors the DIRECT threads** (owner, 2026-12-31: "সে মেসেজগুলা স্টাফের সবাই মনিটর
   * করতে পারবে"). Reading one thread was already open to all of `ORDER_STAFF_ROLES` (`openConversationFor`),
   * but listing them was open to ADMIN / MANAGER / SUPPORT alone, so a counselor or HR could open a thread by
   * id and never find one. The widening is deliberately confined to DIRECT: the SERVICE list, which is the
   * office chat list master-web has always shown, answers exactly as before for every role.
   */
  async getUserConversations(
    userId: string,
    unreadOnly = false,
    kind: 'SERVICE' | 'DIRECT' = 'SERVICE',
  ) {
    const currentUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true },
    });

    const isCounselor = currentUser?.role === UserRole.COUNSELOR;
    const isAdminOrStaff =
      currentUser?.role === UserRole.ADMIN ||
      currentUser?.role === UserRole.MANAGER ||
      currentUser?.role === UserRole.SUPPORT;

    let whereClause: any;

    if (kind === 'DIRECT' && isOrderStaff(currentUser?.role)) {
      whereClause = {};
    } else if (isAdminOrStaff) {
      whereClause = {};
    } else if (isCounselor) {
      whereClause = {
        OR: [
          { counselorId: userId },
          { participants: { some: { userId, isActive: true } } },
          { flowType: 'CLIENT_COUNSELOR' },
        ],
      };
    } else {
      whereClause = {
        OR: [
          { clientId: userId },
          { clientUser: { id: userId } },
          { clientProfile: { userId } },
          { counselorId: userId },
          { partnerId: userId },
          { participants: { some: { userId, isActive: true } } },
        ],
      };
    }

    const conversations = await this.prisma.chatSession.findMany({
      where: {
        AND: [
          whereClause,
          kind === 'DIRECT'
            ? { directPartnerId: { not: CATEGORY_CHAT } }
            : { directPartnerId: CATEGORY_CHAT },
        ],
      },
      orderBy: {
        updatedAt: 'desc',
      },
      include: {
        service: {
          include: {
            category: true,
          },
        },
        clientUser: {
          select: {
            id: true,
            name: true,
            mobileNumber: true,
            profilePhoto: true,
            role: true,
          },
        },
        counselorUser: {
          select: {
            id: true,
            name: true,
            mobileNumber: true,
            profilePhoto: true,
            role: true,
          },
        },
        partnerUser: {
          select: {
            id: true,
            name: true,
            mobileNumber: true,
            profilePhoto: true,
            role: true,
          },
        },
        participants: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                role: true,
                status: true,
              },
            },
          },
        },
        messages: {
          where: { isDeleted: false },
          orderBy: {
            createdAt: 'desc',
          },
          take: 1,
          select: {
            id: true,
            text: true,
            type: true,
            createdAt: true,
            senderId: true,
            isRead: true,
          },
        },
        _count: {
          select: {
            messages: {
              where: { isDeleted: false },
            },
          },
        },
      },
    });

    if (conversations.length === 0) {
      return [];
    }

    // Batch query unread messages count per session for the authenticated user session
    const sessionIds = conversations.map((c) => c.id);
    const unreadCounts = await this.prisma.message.groupBy({
      by: ['sessionId'],
      where: {
        sessionId: { in: sessionIds },
        senderId: { not: userId },
        isRead: false,
        isDeleted: false,
      },
      _count: {
        id: true,
      },
    });

    const unreadMap = new Map<string, number>();
    for (const item of unreadCounts) {
      unreadMap.set(item.sessionId, item._count.id);
    }

    const enriched = conversations.map((conv) => {
      const unreadCount = unreadMap.get(conv.id) || 0;
      return {
        ...conv,
        unreadCount,
        lastMessage: conv.messages[0] || null,
      };
    });

    if (unreadOnly) {
      return enriched.filter((c) => c.unreadCount > 0);
    }

    return enriched;
  }
}
