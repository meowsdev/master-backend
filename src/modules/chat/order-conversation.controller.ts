import { OrderStatus, UserRole } from '@prisma/client';
import { isUnassignedHold } from './order-chat-policy';
import {
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { ChatSessionService } from './chat-session.service';
import { isOrderStaff } from '../auth/role-policy';
import { buildOrderPeople, isOrderAccepted } from '../orders/order-view';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

/** The office roles that can be in an order's chat (the same list the chat's own membership uses). */
const STAFF_CHAT_ROLES: UserRole[] = [
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.SUPPORT,
  UserRole.HR,
  UserRole.COUNSELOR,
];

@ApiTags('Chat')
@Auth()
@Controller('chat/orders')
export class OrderConversationController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: ChatSessionService,
  ) {}

  /**
   * Who is in this order's chat and how far each of them has read it (owner, 2026-12-10): the web marks a message
   * "seen by" from this, and lists who has and has not seen it. The people are exactly the ones the avatar row
   * shows this viewer (buildOrderPeople), so a client never learns whether the office read a message, while
   * staff see everyone. Read-only: nothing is written here.
   */
  @Get(':orderId/read-state')
  @ApiOperation({
    summary: "Who is in an order's chat and how far each has read it",
  })
  async readState(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        serviceId: true,
        clientId: true,
        orderStatus: true,
        acceptedAt: true,
        client: {
          select: {
            userId: true,
            user: {
              select: {
                id: true,
                name: true,
                username: true,
                profilePhoto: true,
              },
            },
          },
        },
        partner: {
          select: {
            companyName: true,
            userId: true,
            user: {
              select: {
                id: true,
                name: true,
                username: true,
                profilePhoto: true,
              },
            },
          },
        },
        specialist: {
          select: {
            userId: true,
            user: {
              select: {
                id: true,
                name: true,
                username: true,
                profilePhoto: true,
              },
            },
          },
        },
        counselor: {
          select: {
            id: true,
            name: true,
            username: true,
            profilePhoto: true,
            role: true,
          },
        },
        createdBy: {
          select: {
            id: true,
            name: true,
            username: true,
            profilePhoto: true,
            role: true,
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    const isStaff = isOrderStaff(req.user.role);
    const isOnOrder =
      order.client?.userId === req.user.id ||
      (order.orderStatus !== OrderStatus.PENDING &&
        (order.partner?.userId === req.user.id ||
          order.specialist?.userId === req.user.id));
    if (!isStaff && !isOnOrder)
      throw new ForbiddenException('This chat is not yours');

    const category = await this.prisma.service.findUnique({
      where: { id: order.serviceId },
      select: { categoryId: true },
    });
    const session = category
      ? await this.prisma.chatSession.findUnique({
          where: {
            clientProfileId_categoryId: {
              clientProfileId: order.clientId,
              categoryId: category.categoryId,
            },
          },
          select: { id: true },
        })
      : null;
    if (!session) return { sessionId: null, people: [] };

    // The same people, in the same order, as the chat header's avatar row shows this viewer.
    const people = buildOrderPeople(
      order,
      { id: req.user.id, role: req.user.role },
      isOrderAccepted(order),
    );

    /*
     * The office sees the whole office (owner, 2026-12-11): besides the order's counselor and whoever made it, every
     * staff member who joined this chat, so an admin can tell whether the counselor and the others have read it.
     * Only for a staff viewer: a client, partner or specialist never learns the office is there at all.
     */
    if (isStaff) {
      const joined = await this.prisma.chatParticipant.findMany({
        where: {
          sessionId: session.id,
          isActive: true,
          user: { role: { in: STAFF_CHAT_ROLES } },
        },
        select: {
          user: {
            select: {
              id: true,
              name: true,
              username: true,
              profilePhoto: true,
              role: true,
            },
          },
        },
      });
      const known = new Set(people.map((person) => person.userId));
      for (const { user } of joined) {
        if (!user?.id || known.has(user.id)) continue;
        known.add(user.id);
        people.push({
          userId: user.id,
          role: user.role === UserRole.COUNSELOR ? 'COUNSELOR' : 'ADMIN',
          name: user.name || user.username || null,
          photoUrl: user.profilePhoto ?? null,
        });
      }
    }

    const marks = await this.prisma.chatReadMark.findMany({
      where: {
        sessionId: session.id,
        orderKey: orderId,
        userId: { in: people.map((person) => person.userId) },
      },
      select: { userId: true, lastReadAt: true },
    });
    const readAt = new Map(marks.map((mark) => [mark.userId, mark.lastReadAt]));
    return {
      sessionId: session.id,
      people: people.map((person) => ({
        ...person,
        lastReadAt: readAt.get(person.userId) ?? null,
      })),
    };
  }

  /**
   * The partner (or assigned specialist) opens the client's chat for one of their orders.
   * The client's per-service conversation is reused, and the partner joins it as a participant,
   * which is what the message endpoints check. Nobody else can join through this route.
   */
  @Get(':orderId/conversation')
  @ApiOperation({
    summary: 'Conversation of an order, for the partner handling it',
  })
  async forPartner(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        serviceId: true,
        clientId: true,
        orderStatus: true,
        isOnHold: true,
        partner: { select: { userId: true } },
        specialist: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    // Staff watch and join the conversation that already exists; they never start one.
    if (isOrderStaff(req.user.role)) {
      const category = await this.prisma.service.findUnique({
        where: { id: order.serviceId },
        select: { categoryId: true },
      });
      const existing = category
        ? await this.prisma.chatSession.findUnique({
            where: {
              clientProfileId_categoryId: {
                clientProfileId: order.clientId,
                categoryId: category.categoryId,
              },
            },
          })
        : null;
      if (existing) return existing;
      // Staff's Unassigned (hold) order is talked over with the client before any partner has it: its chat is
      // started here, with the client only (no partner on the conversation).
      if (isUnassignedHold(order))
        return this.sessions.getOrCreateConversation({
          serviceId: order.serviceId,
          clientProfileId: order.clientId,
        });
      throw new NotFoundException('This order has no chat yet');
    }

    // A pending order's partner is only a stand-in (nobody has taken it yet), so it is nobody's to open.
    const isHandlingOrder =
      order.orderStatus !== OrderStatus.PENDING &&
      (order.partner.userId === req.user.id ||
        order.specialist?.userId === req.user.id);
    if (!isHandlingOrder)
      throw new ForbiddenException(
        'Only the partner handling this order can open its chat',
      );

    const session = await this.sessions.getOrCreateConversation({
      serviceId: order.serviceId,
      clientProfileId: order.clientId,
      partnerId: order.partner.userId,
    });

    if (!session) throw new NotFoundException('Conversation not found');

    await this.prisma.chatParticipant.upsert({
      where: {
        sessionId_userId: { sessionId: session.id, userId: req.user.id },
      },
      update: { isActive: true, leftAt: null },
      create: { sessionId: session.id, userId: req.user.id },
    });
    return session;
  }
}
