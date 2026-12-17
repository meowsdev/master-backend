import { BadRequestException, ConflictException } from '@nestjs/common';
import { PartnerTermsService } from './partner-terms.service';

const sections = [{ heading: 'Conduct', points: ['No violence.'] }];

function build(
  latest: { version: number } | null,
  kyc: { status: string; termsVersion: string | null } | null = null,
) {
  const tx = {
    partnerTermsAcceptance: { create: jest.fn() },
    partnerKyc: { updateMany: jest.fn() },
  };
  const prisma = {
    partnerTermsVersion: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          latest
            ? { ...latest, title: 'Terms', sections, createdAt: new Date() }
            : null,
        ),
      findMany: jest
        .fn()
        .mockResolvedValue(
          latest
            ? [{ ...latest, title: 'Terms', sections, createdAt: new Date() }]
            : [],
        ),
      create: jest
        .fn()
        .mockImplementation(
          ({ data }: { data: { version: number; title: string } }) =>
            Promise.resolve({ ...data, createdAt: new Date() }),
        ),
    },
    partnerProfile: {
      findUnique: jest.fn().mockResolvedValue({ id: 'pp1', kyc }),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  return { service: new PartnerTermsService(prisma as never), prisma, tx };
}

describe('the partner terms in force', () => {
  it('is nothing at all until an admin publishes one (no built-in text)', async () => {
    await expect(build(null).service.current()).resolves.toBeNull();
  });

  it('lists only what an admin published', async () => {
    const versions = await build({ version: 2 }).service.versions();
    expect(versions.map((terms) => terms.version)).toEqual([2]);
    await expect(build(null).service.versions()).resolves.toEqual([]);
  });
});

describe('an admin publishing new terms', () => {
  it('saves the first text as version 1, cleaned up', async () => {
    const { service, prisma } = build(null);
    await service.publish(
      {
        title: ' New terms ',
        sections: [
          { heading: ' Conduct ', points: [' No violence. ', '  '] },
          { heading: '', points: ['x'] },
        ],
      },
      'admin',
    );
    expect(prisma.partnerTermsVersion.create).toHaveBeenCalledWith({
      data: {
        version: 1,
        title: 'New terms',
        sections: [{ heading: 'Conduct', points: ['No violence.'] }],
        createdById: 'admin',
      },
    });
  });

  it('refuses empty terms', async () => {
    await expect(
      build(null).service.publish(
        { title: 'T', sections: [{ heading: 'H', points: [' '] }] },
        'admin',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('partners accepting', () => {
  it('asks a verified partner once for a newer version', async () => {
    await expect(
      build(
        { version: 2 },
        { status: 'APPROVED', termsVersion: '1' },
      ).service.mine('u1'),
    ).resolves.toMatchObject({ needsAcceptance: true, acceptedVersion: 1 });
    await expect(
      build(
        { version: 2 },
        { status: 'APPROVED', termsVersion: '2' },
      ).service.mine('u1'),
    ).resolves.toMatchObject({ needsAcceptance: false });
  });

  it('does not ask someone who is not verified (they accept with their KYC)', async () => {
    await expect(
      build(
        { version: 2 },
        { status: 'PENDING', termsVersion: '1' },
      ).service.mine('u1'),
    ).resolves.toMatchObject({ needsAcceptance: false });
  });

  it('records the acceptance as proof and on the KYC', async () => {
    const { service, tx } = build(
      { version: 2 },
      { status: 'APPROVED', termsVersion: '1' },
    );
    await service.accept('u1', 2);
    expect(tx.partnerTermsAcceptance.create).toHaveBeenCalledWith({
      data: { partnerId: 'pp1', version: 2 },
    });
    const [[update]] = tx.partnerKyc.updateMany.mock.calls as [
      [{ where: unknown; data: { termsVersion: string } }],
    ];
    expect(update.where).toEqual({ partnerId: 'pp1' });
    expect(update.data.termsVersion).toBe('2');
  });

  it('asks nobody to accept while no terms are published', async () => {
    await expect(
      build(null, { status: 'APPROVED', termsVersion: null }).service.mine(
        'u1',
      ),
    ).resolves.toMatchObject({ terms: null, needsAcceptance: false });
  });

  it('refuses an acceptance while no terms are published', async () => {
    await expect(
      build(null, { status: 'APPROVED', termsVersion: null }).service.accept(
        'u1',
        1,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses an acceptance of an older version', async () => {
    await expect(
      build(
        { version: 3 },
        { status: 'APPROVED', termsVersion: '1' },
      ).service.accept('u1', 2),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
