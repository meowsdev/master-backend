import { isOrderStaff } from '../auth/role-policy';

/**
 * "May this person open this conversation, and mark them as in it."
 *
 * The HTTP controller (`assertAccess`) and the socket gateway (`authorize`) asked exactly the same three
 * questions — the same `findFirst` with the same six-way OR, the same counselor claim, the same participant
 * upsert — in two copies of 41 lines. One copy drifting from the other is how someone ends up able to read a
 * conversation over sockets that the API refuses them, so the rule lives here once.
 *
 * What stays with the caller is only how it refuses: the controller throws `ForbiddenException`, the gateway
 * `WsException`. This function answers with the conversation, or `null`, and never throws.
 */
export const CONVERSATION_ACCESS_DENIED = 'Conversation access denied';

type ConversationRow = {
  id: string;
  counselorId: string | null;
  flowType?: unknown;
};

type ChatAccessPrisma = {
  chatSession: {
    findFirst: (args: unknown) => Promise<ConversationRow | null>;
    update?: (args: unknown) => Promise<unknown>;
  };
  chatParticipant: {
    upsert?: (args: unknown) => Promise<unknown>;
  };
};

/** The six ways a non-staff person can belong to a conversation. Staff see every conversation. */
export const conversationAccessWhere = (
  conversationId: string,
  userId: string,
  isStaffOrCounselor: boolean,
) =>
  isStaffOrCounselor
    ? { id: conversationId }
    : {
        id: conversationId,
        OR: [
          { customerId: userId },
          { customerUser: { id: userId } },
          { customerProfile: { userId } },
          { counselorId: userId },
          { providerId: userId },
          { participants: { some: { userId, isActive: true } } },
        ],
      };

/**
 * Returns the conversation when the person may open it, `null` when they may not.
 *
 * Side effects, both of them exactly as the two copies had them and both `.catch(() => {})` so a write that
 * fails can never close a chat that the person is allowed to read:
 *  - an unclaimed conversation gets the counselor who just opened it;
 *  - the person is recorded as an active participant.
 *
 * The optional calls (`update?`, `upsert?`) are guarded because the gateway's tests hand in a partial client.
 */
export async function openConversationFor(
  prisma: ChatAccessPrisma,
  conversationId: string,
  userId: string,
  role: string | null | undefined,
): Promise<ConversationRow | null> {
  const isStaffOrCounselor = isOrderStaff(role as never);

  const conversation = await prisma.chatSession.findFirst({
    where: conversationAccessWhere(conversationId, userId, isStaffOrCounselor),
    select: { id: true, counselorId: true, flowType: true },
  });

  if (!conversation) return null;

  if (!conversation.counselorId && role === 'COUNSELOR' && prisma.chatSession.update) {
    await prisma.chatSession
      .update({
        where: { id: conversationId },
        data: { counselorId: userId, assignedAt: new Date() },
      })
      .catch(() => {});
  }

  if (prisma.chatParticipant.upsert) {
    await prisma.chatParticipant
      .upsert({
        where: { sessionId_userId: { sessionId: conversationId, userId } },
        update: { isActive: true, leftAt: null },
        create: { sessionId: conversationId, userId, isActive: true },
      })
      .catch(() => {});
  }

  return conversation;
}
