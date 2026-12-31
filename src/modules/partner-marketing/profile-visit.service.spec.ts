import { NotFoundException } from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { ProfileVisitService } from './profile-visit.service';

/**
 * A shared link carries one of two things (owner, 2026-12-31): the random share code every partner keeps,
 * or their username once they have one. Both have to reach the same partner, and the code must keep
 * answering exactly as it did before the username was allowed.
 */
describe('ProfileVisitService.recordClick', () => {
  const human = {
    visitorKey: 'key-1',
    source: 'direct' as const,
    isRobot: false,
  };
  const found = { id: 'p1', user: { username: 'rahim', id: 'u1' } };

  const makePrisma = (byCode: unknown, byUsername: unknown) => ({
    partnerProfile: {
      findUnique: jest.fn().mockResolvedValue(byCode),
      findFirst: jest.fn().mockResolvedValue(byUsername),
    },
    profileVisit: { create: jest.fn().mockResolvedValue({ id: 'v1' }) },
  });

  it('finds the partner by the share code, and never asks for a username then', async () => {
    const prisma = makePrisma(found, null);
    const service = new ProfileVisitService(prisma as never);

    const answer = await service.recordClick('ABCD2345', human);

    expect(answer).toEqual({ visitId: 'v1', username: 'rahim', userId: 'u1' });
    expect(prisma.partnerProfile.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { shareCode: 'ABCD2345' } }),
    );
    expect(prisma.partnerProfile.findFirst).not.toHaveBeenCalled();
  });

  it('falls back to the username when no code matches, and counts the click', async () => {
    const prisma = makePrisma(null, found);
    const service = new ProfileVisitService(prisma as never);

    const answer = await service.recordClick('rahim', human);

    expect(answer).toEqual({ visitId: 'v1', username: 'rahim', userId: 'u1' });
    expect(prisma.profileVisit.create).toHaveBeenCalled();
  });

  it('only accepts a username whose account and partner side are both active', async () => {
    const prisma = makePrisma(null, found);
    await new ProfileVisitService(prisma as never).recordClick('rahim', human);

    expect(prisma.partnerProfile.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          partnerStatus: UserStatus.ACTIVE,
          user: { username: 'rahim', status: UserStatus.ACTIVE },
        },
      }),
    );
  });

  it('never reads a blank path segment as a username', async () => {
    const prisma = makePrisma(null, found);
    const service = new ProfileVisitService(prisma as never);

    await expect(service.recordClick('   ', human)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.partnerProfile.findFirst).not.toHaveBeenCalled();
  });

  it('refuses a link that is neither a code nor a username', async () => {
    const prisma = makePrisma(null, null);
    const service = new ProfileVisitService(prisma as never);

    await expect(service.recordClick('nobody', human)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.profileVisit.create).not.toHaveBeenCalled();
  });

  it('sends a robot on its way without counting it', async () => {
    const prisma = makePrisma(null, found);
    const service = new ProfileVisitService(prisma as never);

    const answer = await service.recordClick('rahim', {
      ...human,
      isRobot: true,
    });

    expect(answer).toEqual({ visitId: null, username: 'rahim', userId: 'u1' });
    expect(prisma.profileVisit.create).not.toHaveBeenCalled();
  });
});
