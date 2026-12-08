import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { AuthService } from './auth.service';

// The session service pulls in @nestjs/jwt (ESM, which Jest cannot load); switching never touches sessions.
jest.mock('./sessions.service', () => ({ SessionsService: class {} }));

type Profile = {
  kycGraceUntil: Date | null;
  kyc: { status: string } | null;
  providerStatus?: string;
} | null;

/** One account on `role`, with this provider side (or none). getMe is checked on its own below. */
function build(
  role: string,
  providerProfile: Profile,
  technicianProfile: { id: string; providerAgencyId: string | null } | null = null,
  runningJobs = 0,
) {
  const tx = {
    user: { update: jest.fn() },
    customerProfile: { upsert: jest.fn() },
    providerProfile: { upsert: jest.fn() },
    technicianProfile: { upsert: jest.fn(), update: jest.fn() },
  };
  const prisma = {
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'u1', role, providerProfile, technicianProfile }),
    },
    order: { count: jest.fn().mockResolvedValue(runningJobs) },
    providerProfile: {
      findUnique: jest.fn().mockResolvedValue(providerProfile),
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

describe('Switch Account (one number, customer and provider sides)', () => {
  it('keeps a provider side that staff banned or blocked closed, even with KYC approved (owner, 2026-12-09)', async () => {
    for (const providerStatus of ['BANNED', 'SUSPENDED']) {
      const { service, tx } = build('CUSTOMER', { ...approved, providerStatus });
      await expect(service.switchProfile('u1', 'PROVIDER')).rejects.toBeInstanceOf(ForbiddenException);
      expect(tx.user.update).not.toHaveBeenCalled();
    }
  });

  it('takes a verified customer to their provider side', async () => {
    const { service, tx } = build('CUSTOMER', approved);
    await service.switchProfile('u1', 'PROVIDER');
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { role: 'PROVIDER' },
    });
  });

  it('refuses a customer whose KYC is not approved yet, or who never applied', async () => {
    await expect(
      build('CUSTOMER', pending).service.switchProfile('u1', 'PROVIDER'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build('CUSTOMER', null).service.switchProfile('u1', 'PROVIDER'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets a provider from before KYC go back to provider while their grace period lasts', async () => {
    const { service, tx } = build('CUSTOMER', {
      kycGraceUntil: new Date(Date.now() + 86_400_000),
      kyc: null,
    });
    await service.switchProfile('u1', 'PROVIDER');
    expect(tx.user.update).toHaveBeenCalled();
  });

  it('takes any provider to the customer side, making it on first use', async () => {
    const { service, tx } = build('PROVIDER', pending);
    await service.switchProfile('u1', 'CUSTOMER');
    expect(tx.customerProfile.upsert).toHaveBeenCalledWith({
      where: { userId: 'u1' },
      update: {},
      create: { userId: 'u1' },
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { role: 'CUSTOMER' },
    });
  });

  it('never moves staff to another role', async () => {
    await expect(
      build('ADMIN', approved).service.switchProfile('u1', 'PROVIDER'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build('CUSTOMER', approved).service.switchProfile('u1', 'ADMIN'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does nothing when already on that side', async () => {
    const { service, tx } = build('CUSTOMER', null);
    await service.switchProfile('u1', 'CUSTOMER');
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});

describe('Switch Account for a technician', () => {
  const team = { id: 't1', providerAgencyId: 'pp1' };

  it('takes a technician to their customer side, and back while they are still in the team', async () => {
    const toCustomer = build('TECHNICIAN', null, team);
    await toCustomer.service.switchProfile('u1', 'CUSTOMER');
    expect(toCustomer.tx.customerProfile.upsert).toHaveBeenCalled();
    expect(toCustomer.tx.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { role: 'CUSTOMER' } });

    const back = build('CUSTOMER', null, team);
    await back.service.switchProfile('u1', 'TECHNICIAN');
    expect(back.tx.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { role: 'TECHNICIAN' } });
  });

  it('goes to the customer side even with running jobs', async () => {
    const { service, tx } = build('TECHNICIAN', null, team, 2);
    await service.switchProfile('u1', 'CUSTOMER');
    expect(tx.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { role: 'CUSTOMER' } });
  });

  it('becomes a provider only once their running jobs are done', async () => {
    await expect(build('TECHNICIAN', approved, team, 2).service.switchProfile('u1', 'PROVIDER')).rejects.toBeInstanceOf(ConflictException);
  });

  it('becomes a provider only with an approved KYC, and then leaves the team for good', async () => {
    await expect(build('TECHNICIAN', pending, team).service.switchProfile('u1', 'PROVIDER')).rejects.toBeInstanceOf(ForbiddenException);
    const { service, tx } = build('TECHNICIAN', approved, team);
    await service.switchProfile('u1', 'PROVIDER');
    expect(tx.technicianProfile.update).toHaveBeenCalledWith({ where: { id: 't1' }, data: { providerAgencyId: null } });
    expect(tx.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { role: 'PROVIDER' } });
    // Out of the team: no technician side to go back to.
    await expect(build('PROVIDER', approved, { id: 't1', providerAgencyId: null }).service.switchProfile('u1', 'TECHNICIAN')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('never makes a customer a technician', async () => {
    await expect(build('CUSTOMER', null, null).service.switchProfile('u1', 'TECHNICIAN')).rejects.toBeInstanceOf(BadRequestException);
  });
});
