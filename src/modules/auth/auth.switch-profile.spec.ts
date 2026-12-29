import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AuthService } from './auth.service';

// The session service pulls in @nestjs/jwt (ESM, which Jest cannot load); switching never touches sessions.
jest.mock('./sessions.service', () => ({ SessionsService: class {} }));

type Profile = {
  kycGraceUntil: Date | null;
  kyc: { status: string } | null;
  partnerStatus?: string;
} | null;

/** One account on `role`, with this partner side (or none). getMe is checked on its own below. */
function build(
  role: string,
  partnerProfile: Profile,
  specialistProfile: {
    id: string;
    partnerAgencyId: string | null;
  } | null = null,
  runningJobs = 0,
) {
  const tx = {
    user: { update: jest.fn() },
    clientProfile: { upsert: jest.fn() },
    partnerProfile: { upsert: jest.fn() },
    specialistProfile: { upsert: jest.fn(), update: jest.fn() },
  };
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'u1',
        role,
        partnerProfile,
        specialistProfile,
      }),
    },
    order: { count: jest.fn().mockResolvedValue(runningJobs) },
    partnerProfile: {
      findUnique: jest.fn().mockResolvedValue(partnerProfile),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const service = new AuthService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
  );
  jest.spyOn(service, 'getMe').mockResolvedValue({ id: 'u1' } as never);
  return { service, tx };
}

const approved = { kycGraceUntil: null, kyc: { status: 'APPROVED' } };
const pending = { kycGraceUntil: null, kyc: { status: 'PENDING' } };

describe('Switch Account (one number, client and partner sides)', () => {
  it('keeps a partner side that staff banned or blocked closed, even with KYC approved (owner, 2026-12-09)', async () => {
    for (const partnerStatus of ['BANNED', 'SUSPENDED']) {
      const { service, tx } = build('CLIENT', { ...approved, partnerStatus });
      await expect(
        service.switchProfile('u1', 'PARTNER'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.user.update).not.toHaveBeenCalled();
    }
  });

  it('takes a verified client to their partner side', async () => {
    const { service, tx } = build('CLIENT', approved);
    await service.switchProfile('u1', 'PARTNER');
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { role: 'PARTNER' },
    });
  });

  it('refuses a client whose KYC is not approved yet, or who never applied', async () => {
    await expect(
      build('CLIENT', pending).service.switchProfile('u1', 'PARTNER'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build('CLIENT', null).service.switchProfile('u1', 'PARTNER'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets a partner from before KYC go back to partner while their grace period lasts', async () => {
    const { service, tx } = build('CLIENT', {
      kycGraceUntil: new Date(Date.now() + 86_400_000),
      kyc: null,
    });
    await service.switchProfile('u1', 'PARTNER');
    expect(tx.user.update).toHaveBeenCalled();
  });

  it('takes any partner to the client side, making it on first use', async () => {
    const { service, tx } = build('PARTNER', pending);
    await service.switchProfile('u1', 'CLIENT');
    expect(tx.clientProfile.upsert).toHaveBeenCalledWith({
      where: { userId: 'u1' },
      update: {},
      create: { userId: 'u1' },
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { role: 'CLIENT' },
    });
  });

  it('never moves staff to another role', async () => {
    await expect(
      build('ADMIN', approved).service.switchProfile('u1', 'PARTNER'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build('CLIENT', approved).service.switchProfile('u1', 'ADMIN'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does nothing when already on that side', async () => {
    const { service, tx } = build('CLIENT', null);
    await service.switchProfile('u1', 'CLIENT');
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});

describe('Switch Account for a specialist', () => {
  const team = { id: 't1', partnerAgencyId: 'pp1' };

  it('takes a specialist to their client side, and back while they are still in the team', async () => {
    const toClient = build('SPECIALIST', null, team);
    await toClient.service.switchProfile('u1', 'CLIENT');
    expect(toClient.tx.clientProfile.upsert).toHaveBeenCalled();
    expect(toClient.tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { role: 'CLIENT' },
    });

    const back = build('CLIENT', null, team);
    await back.service.switchProfile('u1', 'SPECIALIST');
    expect(back.tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { role: 'SPECIALIST' },
    });
  });

  it('goes to the client side even with running jobs', async () => {
    const { service, tx } = build('SPECIALIST', null, team, 2);
    await service.switchProfile('u1', 'CLIENT');
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { role: 'CLIENT' },
    });
  });

  it('becomes a partner only once their running jobs are done', async () => {
    await expect(
      build('SPECIALIST', approved, team, 2).service.switchProfile(
        'u1',
        'PARTNER',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('becomes a partner only with an approved KYC, and leaves the team doing it', async () => {
    await expect(
      build('SPECIALIST', pending, team).service.switchProfile('u1', 'PARTNER'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const { service, tx } = build('SPECIALIST', approved, team);
    await service.switchProfile('u1', 'PARTNER');
    expect(tx.specialistProfile.update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: { partnerAgencyId: null },
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { role: 'PARTNER' },
    });
  });

  /*
   * The specialist side is the profile row, nothing else (owner, 2026-12-29). It used to also demand a team or the
   * specialist seat, which locked out anyone in no team the moment they looked at their client side.
   */
  it('goes back to the specialist side from any other side, team or no team', async () => {
    const free = { id: 't1', partnerAgencyId: null };
    for (const side of ['CLIENT', 'PARTNER'] as const) {
      const { service, tx } = build(side, approved, free);
      await service.switchProfile('u1', 'SPECIALIST');
      expect(tx.user.update).toHaveBeenCalledWith({
        where: { id: 'u1' },
        data: { role: 'SPECIALIST' },
      });
    }
  });

  it('never makes a client a specialist', async () => {
    await expect(
      build('CLIENT', null, null).service.switchProfile('u1', 'SPECIALIST'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
