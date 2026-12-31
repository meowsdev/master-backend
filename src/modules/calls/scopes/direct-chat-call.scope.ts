import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MessageType } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CATEGORY_CHAT } from '../../chat/category-chat';
import { ChatGateway } from '../../chat/chat.gateway';
import { ChatReadService } from '../../chat/chat-read.service';
import {
  SENDER_SELECT,
  withSenderDisplayName,
} from '../../chat/message-sender';
import { CallScopeAccess, CallScopeResolver, CallUser } from '../call.types';
import { CallLog, callLogPreview, callLogText } from '../call-log';

/*
 * 1-to-1 call in a client's own thread with one partner, the Inbox's thread (owner, 2026-12-31).
 *
 * The two sides of the thread are the only people in it, so there is nothing to decide about who rings: the
 * other one does. The scope id is the conversation's own id.
 *
 * It is not the order chat's scope. An order's call is a group call that the order's people and the office can
 * join (order-call.scope); this thread has no order and no office in it.
 */
@Injectable()
export class DirectChatCallScope implements CallScopeResolver {
  readonly scope = 'CHAT' as const;
  readonly mode = 'DIRECT' as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly chatGateway: ChatGateway,
    private readonly reads: ChatReadService,
  ) {}

  async resolve(
    user: CallUser,
    conversationId: string,
  ): Promise<CallScopeAccess> {
    const thread = await this.sides(conversationId);
    if (!thread) throw new NotFoundException('Conversation not found');

    const me = thread.sides.find((side) => side.id === user.id);
    const other = thread.sides.find((side) => side.id !== user.id);
    if (!me || !other) {
      throw new ForbiddenException('This conversation is not yours');
    }

    return {
      ringUserIds: [other.id],
      title: nameOf(me),
      maxParticipants: 2,
      displayName: nameOf(me),
      displayPhoto: me.profilePhoto,
      peer: { name: nameOf(other), photo: other.profilePhoto },
    };
  }

  /** The call's history line in the thread: a SYSTEM message, read by whoever was in it, an alert for who missed it. */
  async recordCall(conversationId: string, log: CallLog): Promise<void> {
    const thread = await this.sides(conversationId);
    if (!thread) return;

    const saved = await this.prisma.message.create({
      data: {
        sessionId: conversationId,
        senderId: log.caller.userId,
        text: callLogText(log),
        type: MessageType.SYSTEM,
        isSend: true,
      },
      include: { sender: { select: SENDER_SELECT } },
    });
    await this.prisma.chatSession.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });
    const message = withSenderDisplayName(saved);

    const wasIn = new Set(log.joined.map((person) => person.userId));
    for (const userId of wasIn) {
      await this.reads.markRead(userId, conversationId, null, saved.createdAt);
    }

    const alert = {
      ...(await this.reads.notificationFor(message)),
      preview: callLogPreview(log),
    };
    for (const side of thread.sides) {
      this.chatGateway.publishToUser(side.id, 'conversationUpdated', {
        sessionId: conversationId,
        message,
      });
      if (!wasIn.has(side.id)) {
        this.chatGateway.publishToUser(side.id, 'chatNotification', alert);
      }
    }
  }

  /** The thread's two people, or null when this id is not a direct thread. */
  private async sides(conversationId: string) {
    const session = await this.prisma.chatSession.findFirst({
      where: { id: conversationId, directPartnerId: { not: CATEGORY_CHAT } },
      select: {
        clientUser: SIDE,
        partnerUser: SIDE,
      },
    });
    if (!session?.clientUser || !session.partnerUser) return null;
    return { sides: [session.clientUser, session.partnerUser] };
  }
}

const SIDE = {
  select: {
    id: true,
    name: true,
    profilePhoto: true,
    partnerProfile: { select: { companyName: true } },
  },
};

type Side = {
  id: string;
  name: string | null;
  profilePhoto: string | null;
  partnerProfile: { companyName: string | null } | null;
};

/** What a partner calls themselves wins over their own name, as every order tab shows them. */
const nameOf = (side: Side) =>
  side.partnerProfile?.companyName?.trim() || side.name?.trim() || 'User';
