import { DirectThreadService } from './direct-thread.service';
import { PrismaService } from '../../prisma/prisma.service';

describe('DirectThreadService', () => {
  const prisma = { user: { findFirst: jest.fn() } };
  const service = new DirectThreadService(prisma as unknown as PrismaService);

  beforeEach(() => jest.resetAllMocks());

  it('refuses a partner who tries to start a thread of their own', async () => {
    await expect(
      service.getOrCreate({
        clientUserId: 'partner-1',
        clientRole: 'PARTNER',
        partnerUserId: 'partner-2',
      }),
    ).rejects.toThrow('Only a client can start a chat with a partner');
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it('refuses a specialist as well', async () => {
    await expect(
      service.getOrCreate({
        clientUserId: 'specialist-1',
        clientRole: 'SPECIALIST',
        partnerUserId: 'partner-2',
      }),
    ).rejects.toThrow('Only a client can start a chat with a partner');
  });

  it('refuses messaging yourself', async () => {
    await expect(
      service.getOrCreate({
        clientUserId: 'client-1',
        clientRole: 'CLIENT',
        partnerUserId: 'client-1',
      }),
    ).rejects.toThrow('You cannot message yourself');
  });

  it('refuses a partner who is not active on the partner side', async () => {
    prisma.user.findFirst.mockResolvedValue(null);
    await expect(
      service.getOrCreate({
        clientUserId: 'client-1',
        clientRole: 'CLIENT',
        partnerUserId: 'partner-2',
      }),
    ).rejects.toThrow('Partner not found');
  });
});
