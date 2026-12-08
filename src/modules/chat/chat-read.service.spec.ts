import { MessageType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ChatReadService } from './chat-read.service';

function build(participants: Array<{ userId: string; role: string }>) {
  const prisma = {
    chatSession: {
      findUnique: jest.fn().mockResolvedValue({
        customerId: 'customer',
        providerId: 'old-provider',
        counselorId: null,
        participants: participants.map((p) => ({
          userId: p.userId,
          user: { role: p.role },
        })),
      }),
    },
    order: {
      findUnique: jest.fn().mockResolvedValue({
        provider: { userId: 'provider' },
        technician: { userId: 'technician' },
        referenceCode: 'AB12CD',
        service: { name: 'AC repair', category: { name: 'AC Service' } },
      }),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  return {
    prisma,
    service: new ChatReadService(prisma as unknown as PrismaService),
  };
}

describe('ChatReadService.members', () => {
  it("an order tab: the customer, the order's provider and technician, and the staff who joined", async () => {
    const { service } = build([
      { userId: 'admin-1', role: 'ADMIN' },
      { userId: 'old-provider', role: 'PROVIDER' },
      { userId: 'counselor-1', role: 'COUNSELOR' },
    ]);
    const members = await service.members('s1', 'o1');
    expect(members.sort()).toEqual([
      'admin-1',
      'counselor-1',
      'customer',
      'provider',
      'technician',
    ]);
  });

  it("a pending order's stand-in provider and technician are never told (an Unassigned hold order chats before anyone has it)", async () => {
    const { service, prisma } = build([{ userId: 'counselor-1', role: 'COUNSELOR' }]);
    prisma.order.findUnique.mockResolvedValue({ orderStatus: 'PENDING', provider: { userId: 'provider' }, technician: { userId: 'technician' } } as never);
    const members = await service.members('s1', 'o1');
    expect(members.sort()).toEqual(['counselor-1', 'customer']);
  });

  it('a missing conversation has nobody', async () => {
    const { prisma, service } = build([]);
    prisma.chatSession.findUnique.mockResolvedValue(null);
    await expect(service.members('s1', 'o1')).resolves.toEqual([]);
  });
});

describe('ChatReadService.notificationFor', () => {
  const base = {
    id: 'm1',
    sessionId: 's1',
    orderId: 'o1',
    senderId: 'customer',
    createdAt: new Date(),
    sender: { displayName: 'Rahim', role: 'CUSTOMER' },
  };

  it('names the order, the service and the sender, with the text', async () => {
    const { service } = build([]);
    const alert = await service.notificationFor({
      ...base,
      text: 'কখন আসবেন?',
      type: MessageType.TEXT,
    });
    expect(alert).toMatchObject({
      orderRef: 'AB12CD',
      serviceName: 'AC Service',
      senderName: 'Rahim',
      preview: 'কখন আসবেন?',
    });
  });

  it('says what a voice message is instead of its (empty) text', async () => {
    const { service } = build([]);
    const alert = await service.notificationFor({
      ...base,
      text: null,
      type: MessageType.AUDIO,
    });
    expect(alert.preview).toBe('🎤 ভয়েস মেসেজ');
  });
});

describe('ChatReadService.markRead', () => {
  it('keeps one mark per person and tab, and never moves it back', async () => {
    const { prisma, service } = build([]);
    const at = new Date('2026-12-05T10:00:00Z');
    await service.markRead('u1', 's1', 'o1', at);
    const [sql, ...values] = prisma.$executeRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    expect(sql.join('?')).toContain('GREATEST');
    expect(values).toEqual(['u1', 's1', 'o1', at]);
  });
});
