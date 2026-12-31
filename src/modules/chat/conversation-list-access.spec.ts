import { ChatService } from './chat.service';

/**
 * Who gets which rows out of `getUserConversations`. The DIRECT list is every staff member's monitoring
 * list (owner, 2026-12-31); the SERVICE list must keep answering exactly as it did before that was added.
 */
describe('getUserConversations: whose rows', () => {
  const prisma = {
    user: { findUnique: jest.fn() },
    chatSession: { findMany: jest.fn() },
  };
  const service = new ChatService(prisma as never, {} as never, {} as never);

  const whereOf = () => prisma.chatSession.findMany.mock.calls[0][0].where;

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.chatSession.findMany.mockResolvedValue([]);
  });

  const asRole = (role: string) =>
    prisma.user.findUnique.mockResolvedValue({ id: 'me', role });

  it('gives a counselor every direct thread', async () => {
    asRole('COUNSELOR');
    await service.getUserConversations('me', false, 'DIRECT');
    expect(whereOf().AND[0]).toEqual({});
  });

  it('gives HR every direct thread too', async () => {
    asRole('HR');
    await service.getUserConversations('me', false, 'DIRECT');
    expect(whereOf().AND[0]).toEqual({});
  });

  it('leaves the counselor service list exactly as it was', async () => {
    asRole('COUNSELOR');
    await service.getUserConversations('me', false, 'SERVICE');
    expect(whereOf().AND[0]).toEqual({
      OR: [
        { counselorId: 'me' },
        { participants: { some: { userId: 'me', isActive: true } } },
        { flowType: 'CLIENT_COUNSELOR' },
      ],
    });
  });

  it('gives a client only their own direct threads', async () => {
    asRole('CLIENT');
    await service.getUserConversations('me', false, 'DIRECT');
    expect(whereOf().AND[0]).toHaveProperty('OR');
  });
});
