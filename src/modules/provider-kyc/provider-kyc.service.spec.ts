import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  KYC_FILE_DIR,
  isValidNid,
  kycAllowsOrders,
  kycFileOwner,
  normalizeBdMobile,
} from './kyc-rules';
import { ProviderKycService } from './provider-kyc.service';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const key = (owner: string, n: number) =>
  `${owner}_0000000${n}-0000-4000-8000-000000000000.jpg`;
const FILES = [key(USER, 1), key(USER, 2), key(USER, 3), key(OTHER, 4)];

beforeAll(() => {
  mkdirSync(KYC_FILE_DIR, { recursive: true });
  for (const file of FILES) writeFileSync(join(KYC_FILE_DIR, file), 'x');
});
afterAll(() => {
  for (const file of FILES) rmSync(join(KYC_FILE_DIR, file), { force: true });
});

describe('who may get orders', () => {
  const now = new Date('2027-01-10T00:00:00Z');
  it('a verified provider, always', () => {
    expect(
      kycAllowsOrders(
        { kycGraceUntil: null, kyc: { status: 'APPROVED' } },
        now,
      ),
    ).toBe(true);
  });
  it('a provider from before KYC, only until their grace period ends', () => {
    expect(
      kycAllowsOrders(
        { kycGraceUntil: new Date('2027-01-20'), kyc: null },
        now,
      ),
    ).toBe(true);
    expect(
      kycAllowsOrders(
        { kycGraceUntil: new Date('2027-01-01'), kyc: { status: 'PENDING' } },
        now,
      ),
    ).toBe(false);
  });
  it('a provider an admin marked auto-verified, without any KYC (company employees)', () => {
    expect(kycAllowsOrders({ kycGraceUntil: null, kyc: null, isAutoVerified: true }, now)).toBe(true);
    expect(kycAllowsOrders({ kycGraceUntil: null, kyc: { status: 'REJECTED' }, isAutoVerified: true }, now)).toBe(true);
    expect(kycAllowsOrders({ kycGraceUntil: null, kyc: null, isAutoVerified: false }, now)).toBe(false);
    // A provider side staff blocked or banned never gets orders, verified or not (owner, 2026-12-09).
    expect(kycAllowsOrders({ kycGraceUntil: null, kyc: { status: 'APPROVED' }, isAutoVerified: true, providerStatus: 'BANNED' }, now)).toBe(false);
    expect(kycAllowsOrders({ kycGraceUntil: null, kyc: { status: 'APPROVED' }, providerStatus: 'SUSPENDED' }, now)).toBe(false);
    expect(kycAllowsOrders({ kycGraceUntil: null, kyc: { status: 'APPROVED' }, providerStatus: 'ACTIVE' }, now)).toBe(true);
  });
  it('never a new provider before approval', () => {
    expect(
      kycAllowsOrders({ kycGraceUntil: null, kyc: { status: 'PENDING' } }, now),
    ).toBe(false);
    expect(kycAllowsOrders({ kycGraceUntil: null, kyc: null }, now)).toBe(
      false,
    );
  });
});

describe('form checks', () => {
  it('reads the owner from a file key and refuses anything else', () => {
    expect(kycFileOwner(key(USER, 1))).toBe(USER);
    expect(kycFileOwner('../secret.jpg')).toBeNull();
    expect(kycFileOwner(`${USER}_x.jpg`)).toBeNull();
  });
  it('accepts Bangladeshi mobiles in any common form', () => {
    expect(normalizeBdMobile('01712345678')).toBe('+8801712345678');
    expect(normalizeBdMobile('+880 1712-345678')).toBe('+8801712345678');
    expect(normalizeBdMobile('12345')).toBeNull();
  });
  it('accepts 10, 13 or 17 digit NIDs only', () => {
    expect(
      ['1234567890', '1234567890123', '12345678901234567'].every(isValidNid),
    ).toBe(true);
    expect(isValidNid('12345')).toBe(false);
  });
});

function build(kyc: Record<string, unknown> | null = null, serviceAreas = 1) {
  const prisma = {
    providerProfile: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'pp1',
        kycGraceUntil: null,
        // The account the profile is filled into when the KYC is sent: no name, no area, no address yet.
        user: { mobileNumber: '+8801700000000', name: null, districtId: null, upazilaId: null, addresses: [] },
        kyc,
        _count: { serviceAreas },
      }),
    },
    providerKyc: {
      upsert: jest.fn().mockReturnValue('upsert'),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({}),
    },
    user: { update: jest.fn().mockReturnValue('user') },
    // The home address written from the KYC when the account has none.
    userAddress: { create: jest.fn().mockReturnValue('address') },
    providerTermsAcceptance: {
      create: jest.fn().mockReturnValue('acceptance'),
    },
    providerServiceArea: {
      deleteMany: jest.fn().mockReturnValue('clear-areas'),
      createMany: jest.fn().mockReturnValue('set-areas'),
    },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const locations = { isValidLocation: jest.fn().mockReturnValue(true) };
  // The terms in force are version 1 unless a test says otherwise.
  const terms = { current: jest.fn().mockResolvedValue({ version: 1 }) };
  return {
    service: new ProviderKycService(
      prisma as never,
      locations as never,
      terms as never,
    ),
    prisma,
    terms,
  };
}

const form = {
  fullName: ' Rahim Uddin ',
  fatherName: 'Abdul Karim',
  motherName: 'Salma Begum',
  gender: 'MALE' as const,
  contactPhone: '01733333333',
  postCode: '1207',
  districtId: 1,
  upazilaId: 9,
  addressDetail: 'House 1, Road 2',
  nidNumber: '1234567890',
  nidFrontKey: key(USER, 1),
  nidBackKey: key(USER, 2),
  selfieKey: key(USER, 3),
  acceptTerms: true as const,
  termsVersion: '1',
  emergencyContacts: [
    { name: 'Karim', relation: 'বাবা', phone: '01811111111' },
    { name: 'Salma', relation: 'মা', phone: '01922222222' },
  ],
};

describe('sending the verification', () => {
  it('saves it as waiting for review, with the family numbers stored as +880, and names a nameless account', async () => {
    const { service, prisma } = build();
    await service.submitMine(USER, form);
    const [[upsert]] = prisma.providerKyc.upsert.mock.calls as [
      [{ create: Record<string, unknown> }],
    ];
    expect(upsert.create).toEqual(
      expect.objectContaining({
        status: 'PENDING',
        fullName: 'Rahim Uddin',
        nidFrontUrl: key(USER, 1),
        emergencyContacts: [
          { name: 'Karim', relation: 'বাবা', phone: '+8801811111111' },
          { name: 'Salma', relation: 'মা', phone: '+8801922222222' },
        ],
      }),
    );
    // The profile is filled from the form that was just sent (owner, 2026-12-10): name, area and home address.
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: USER },
      data: { name: 'Rahim Uddin', districtId: form.districtId, upazilaId: form.upazilaId },
    });
    expect(prisma.userAddress.create).toHaveBeenCalledWith({
      data: { userId: USER, addressText: form.addressDetail.trim(), isDefault: true },
    });
  });

  it('never overwrites a name, an area or an address the provider already has', async () => {
    const { service, prisma } = build();
    prisma.providerProfile.findUnique.mockResolvedValue({
      id: 'pp1',
      kycGraceUntil: null,
      user: { mobileNumber: '+8801700000000', name: 'Old Name', districtId: 5, upazilaId: 55, addresses: [{ id: 'a1' }] },
      kyc: null,
      _count: { serviceAreas: 1 },
    });
    await service.submitMine(USER, form);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.userAddress.create).not.toHaveBeenCalled();
  });

  it("refuses someone else's pictures", async () => {
    await expect(
      build().service.submitMine(USER, { ...form, nidBackKey: key(OTHER, 4) }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("refuses the provider's own number or the same number twice as emergency contacts", async () => {
    const own = [
      { name: 'Me', relation: 'নিজে', phone: '01700000000' },
      form.emergencyContacts[0],
    ];
    await expect(
      build().service.submitMine(USER, { ...form, emergencyContacts: own }),
    ).rejects.toThrow('not your own number');
    const twice = [
      form.emergencyContacts[0],
      { ...form.emergencyContacts[0], name: 'Again' },
    ];
    await expect(
      build().service.submitMine(USER, { ...form, emergencyContacts: twice }),
    ).rejects.toThrow('different number');
  });

  it('keeps the personal details, with the contact number stored as +880', async () => {
    const { service, prisma } = build();
    await service.submitMine(USER, form);
    const [[upsert]] = prisma.providerKyc.upsert.mock.calls as [
      [{ create: Record<string, unknown> }],
    ];
    expect(upsert.create).toEqual(
      expect.objectContaining({
        fatherName: 'Abdul Karim',
        motherName: 'Salma Begum',
        gender: 'MALE',
        postCode: '1207',
      }),
    );
  });

  it('always keeps the login number as the phone, whatever the form sends', async () => {
    const { service, prisma } = build();
    await service.submitMine(USER, { ...form, contactPhone: '01999999999' });
    const [[upsert]] = prisma.providerKyc.upsert.mock.calls as [
      [{ create: Record<string, unknown> }],
    ];
    expect(upsert.create.contactPhone).toBe('+8801700000000');
  });

  it('refuses a post code that is not 4 digits', async () => {
    await expect(
      build().service.submitMine(USER, { ...form, postCode: '12' }),
    ).rejects.toThrow('post code');
  });

  it('needs at least one work area first', async () => {
    await expect(build(null, 0).service.submitMine(USER, form)).rejects.toThrow(
      'area',
    );
  });

  it('cannot change an approved verification', async () => {
    await expect(
      build({ status: 'APPROVED' }).service.submitMine(USER, form),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('private pictures', () => {
  it('show to their owner and to an admin, never to another provider', () => {
    const { service } = build();
    expect(
      service.filePath(key(USER, 1), { id: USER, role: 'PROVIDER' }),
    ).toContain(key(USER, 1));
    expect(
      service.filePath(key(USER, 1), { id: 'admin', role: 'ADMIN' }),
    ).toContain(key(USER, 1));
    expect(() =>
      service.filePath(key(USER, 1), { id: OTHER, role: 'PROVIDER' }),
    ).toThrow(ForbiddenException);
  });
});

describe('admin review', () => {
  it('needs a reason to reject', async () => {
    await expect(
      build().service.review('k1', { status: 'REJECTED' }, 'admin'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('only reviews a verification that is waiting', async () => {
    const { service, prisma } = build();
    prisma.providerKyc.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.review('k1', { status: 'APPROVED' }, 'admin'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('a customer applying to be a provider on the same number', () => {
  it('gets a provider side (no orders, no grace) so they can fill in the KYC', async () => {
    const { service, prisma } = build();
    (prisma.providerProfile as Record<string, jest.Mock>).upsert = jest
      .fn()
      .mockResolvedValue({});
    await service.apply(USER);
    expect(
      (prisma.providerProfile as Record<string, jest.Mock>).upsert,
    ).toHaveBeenCalledWith({
      where: { userId: USER },
      create: { userId: USER, kind: 'HOME' },
      update: { kind: 'HOME' },
    });
  });

  it('keeps the kind they chose, so the digital form opens (docs/digital-service.md)', async () => {
    const { service, prisma } = build();
    (prisma.providerProfile as Record<string, jest.Mock>).upsert = jest
      .fn()
      .mockResolvedValue({});
    await service.apply(USER, 'DIGITAL');
    expect(
      (prisma.providerProfile as Record<string, jest.Mock>).upsert,
    ).toHaveBeenCalledWith({
      where: { userId: USER },
      create: { userId: USER, kind: 'DIGITAL' },
      update: { kind: 'DIGITAL' },
    });
  });
});

describe('the provider terms', () => {
  it('records when and which version the provider accepted, with every send', async () => {
    const { service, prisma } = build();
    await service.submitMine(USER, form);
    const [[upsert]] = prisma.providerKyc.upsert.mock.calls as [
      [{ create: Record<string, unknown> }],
    ];
    expect(upsert.create.termsVersion).toBe('1');
    expect(prisma.providerTermsAcceptance.create).toHaveBeenCalledWith({
      data: { providerId: 'pp1', version: 1 },
    });
    expect(upsert.create.termsAcceptedAt).toBeInstanceOf(Date);
  });
});

describe('terms changed while the form was open', () => {
  it('refuses the send, so the provider reads and accepts the new version first', async () => {
    const { service, terms, prisma } = build();
    terms.current.mockResolvedValue({ version: 2 });
    await expect(service.submitMine(USER, form)).rejects.toThrow(
      'terms have changed',
    );
    expect(prisma.providerKyc.upsert).not.toHaveBeenCalled();
  });
});

describe('an admin filling in and verifying a KYC for a provider', () => {
  // The admin's form: the provider's own fields without the terms (the provider accepts those themselves).
  const adminForm = Object.fromEntries(
    Object.entries(form).filter(
      ([field]) => field !== 'acceptTerms' && field !== 'termsVersion',
    ),
  ) as Omit<typeof form, 'acceptTerms' | 'termsVersion'>;
  const areas = [{ districtId: 1, upazilaId: 9 }];

  it('approves it at once, records the admin, sets the work areas, and does not invent a terms acceptance', async () => {
    const { service, prisma } = build();
    jest.spyOn(service, 'findForMember').mockResolvedValue({} as never);
    await service.verifyForMember(
      USER,
      { ...adminForm, serviceAreas: areas },
      'admin-1',
    );
    const [[upsert]] = prisma.providerKyc.upsert.mock.calls as [
      [{ create: Record<string, unknown> }],
    ];
    expect(upsert.create).toEqual(
      expect.objectContaining({
        status: 'APPROVED',
        reviewedById: 'admin-1',
        nidNumber: '1234567890',
      }),
    );
    expect(upsert.create).not.toHaveProperty('termsAcceptedAt');
    expect(prisma.providerServiceArea.createMany).toHaveBeenCalledWith({
      data: [{ providerId: 'pp1', districtId: 1, upazilaId: 9 }],
    });
    expect(prisma.providerTermsAcceptance.create).not.toHaveBeenCalled();
  });

  it('needs a work area when the provider has none', async () => {
    await expect(
      build(null, 0).service.verifyForMember(USER, adminForm, 'admin-1'),
    ).rejects.toThrow('area');
  });

  it('only takes pictures uploaded for this provider', async () => {
    await expect(
      build().service.verifyForMember(
        USER,
        { ...adminForm, nidFrontKey: key(OTHER, 4) },
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('an admin accepting the provider terms on the provider’s behalf', () => {
  const adminForm = Object.fromEntries(
    Object.entries(form).filter(([field]) => field !== 'acceptTerms' && field !== 'termsVersion'),
  ) as Omit<typeof form, 'acceptTerms' | 'termsVersion'>;
  const areas = [{ districtId: 1, upazilaId: 9 }];

  it('records the acceptance and its version', async () => {
    const { service, prisma } = build();
    jest.spyOn(service, 'findForMember').mockResolvedValue({} as never);
    await service.verifyForMember(USER, { ...adminForm, serviceAreas: areas, acceptTerms: true, termsVersion: '1' }, 'admin-1');
    const [[upsert]] = prisma.providerKyc.upsert.mock.calls as [[{ create: Record<string, unknown> }]];
    expect(upsert.create).toHaveProperty('termsAcceptedAt');
    expect(upsert.create.termsVersion).toBe('1');
    expect(prisma.providerTermsAcceptance.create).toHaveBeenCalledWith({ data: { providerId: 'pp1', version: 1 } });
  });

  it('refuses a version that is no longer the one in force', async () => {
    const { service } = build();
    jest.spyOn(service, 'findForMember').mockResolvedValue({} as never);
    await expect(
      service.verifyForMember(USER, { ...adminForm, serviceAreas: areas, acceptTerms: true, termsVersion: '0' }, 'admin-1'),
    ).rejects.toThrow('provider terms have changed');
  });
});

describe('the office opening a provider side for an existing account', () => {
  function build(role: string | null) {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(role ? { role } : null) },
      providerProfile: { upsert: jest.fn() },
    };
    const service = new ProviderKycService(prisma as never, {} as never, {} as never);
    jest.spyOn(service, 'findForMember').mockResolvedValue({} as never);
    return { service, prisma };
  }

  it('gives a technician a provider side without touching their role', async () => {
    const { service, prisma } = build('TECHNICIAN');
    await service.applyForMember(USER);
    expect(prisma.providerProfile.upsert).toHaveBeenCalledWith({ where: { userId: USER }, create: { userId: USER }, update: {} });
  });

  it('refuses an office account', async () => {
    await expect(build('COUNSELOR').service.applyForMember(USER)).rejects.toThrow('provider side');
  });

  it('refuses an account that does not exist', async () => {
    await expect(build(null).service.applyForMember(USER)).rejects.toThrow('Member not found');
  });
});
