import {
  CONVERSATION_ACCESS_DENIED,
  conversationAccessWhere,
  openConversationFor,
} from './conversation-access';

const conversationId = 'conversation-1';
const userId = 'user-1';

const makePrisma = (
  row: unknown = { id: conversationId, counselorId: null },
) => ({
  chatSession: {
    findFirst: jest.fn().mockResolvedValue(row),
    update: jest.fn().mockResolvedValue({}),
  },
  chatParticipant: { upsert: jest.fn().mockResolvedValue({}) },
});

describe('conversation access', () => {
  it('lets staff ask for the conversation by id alone', () => {
    expect(conversationAccessWhere(conversationId, userId, true)).toEqual({
      id: conversationId,
    });
  });

  it('keeps all six ways a client or partner belongs to a conversation', () => {
    const where = conversationAccessWhere(conversationId, userId, false) as {
      id: string;
      OR: unknown[];
    };
    expect(where.id).toBe(conversationId);
    expect(where.OR).toEqual([
      { clientId: userId },
      { clientUser: { id: userId } },
      { clientProfile: { userId } },
      { counselorId: userId },
      { partnerId: userId },
      { participants: { some: { userId, isActive: true } } },
    ]);
  });

  it('answers null for someone who is not in the conversation', async () => {
    const prisma = makePrisma(null);
    await expect(
      openConversationFor(prisma, conversationId, userId, 'CLIENT'),
    ).resolves.toBeNull();
    expect(prisma.chatParticipant.upsert).not.toHaveBeenCalled();
  });

  it('records the person as an active participant when they may open it', async () => {
    const prisma = makePrisma();
    await openConversationFor(prisma, conversationId, userId, 'CLIENT');
    expect(prisma.chatParticipant.upsert).toHaveBeenCalledWith({
      where: { sessionId_userId: { sessionId: conversationId, userId } },
      update: { isActive: true, leftAt: null },
      create: { sessionId: conversationId, userId, isActive: true },
    });
  });

  it('gives an unclaimed conversation to the counselor who opened it', async () => {
    const prisma = makePrisma();
    await openConversationFor(prisma, conversationId, userId, 'COUNSELOR');
    expect(prisma.chatSession.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: conversationId },
        data: expect.objectContaining({ counselorId: userId }),
      }),
    );
  });

  it('does not take a conversation away from the counselor who has it', async () => {
    const prisma = makePrisma({
      id: conversationId,
      counselorId: 'someone-else',
    });
    await openConversationFor(prisma, conversationId, userId, 'COUNSELOR');
    expect(prisma.chatSession.update).not.toHaveBeenCalled();
  });

  it('still lets the chat open when the two side writes fail', async () => {
    const prisma = makePrisma();
    prisma.chatSession.update.mockRejectedValue(new Error('db down'));
    prisma.chatParticipant.upsert.mockRejectedValue(new Error('db down'));
    await expect(
      openConversationFor(prisma, conversationId, userId, 'COUNSELOR'),
    ).resolves.toMatchObject({ id: conversationId });
  });

  it('works with a client that has no update or upsert at all', async () => {
    const prisma = {
      chatSession: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: conversationId, counselorId: null }),
      },
      chatParticipant: {},
    };
    await expect(
      openConversationFor(prisma, conversationId, userId, 'COUNSELOR'),
    ).resolves.toMatchObject({ id: conversationId });
  });

  it('refuses with the one message both the API and the socket send', () => {
    expect(CONVERSATION_ACCESS_DENIED).toBe('Conversation access denied');
  });
});
