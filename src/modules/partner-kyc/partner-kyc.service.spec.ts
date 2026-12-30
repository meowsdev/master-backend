import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import {
  KYC_FILE_DIR,
  isValidNid,
  kycAllowsOrders,
  kycFileOwner,
  normalizeBdMobile,
} from './kyc-rules';
import { PartnerKycService } from './partner-kyc.service';
import { PROFILE_PHOTO_DIR } from '../uploads/profile-photo';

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
  it('a verified partner, always', () => {
    expect(
      kycAllowsOrders(
        { kycGraceUntil: null, kyc: { status: 'APPROVED' } },
        now,
      ),
    ).toBe(true);
  });
  it('a partner from before KYC, only until their grace period ends', () => {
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
  it('a partner an admin marked auto-verified, without any KYC (company employees)', () => {
    expect(
      kycAllowsOrders(
        { kycGraceUntil: null, kyc: null, isAutoVerified: true },
        now,
      ),
    ).toBe(true);
    expect(
      kycAllowsOrders(
        {
          kycGraceUntil: null,
          kyc: { status: 'REJECTED' },
          isAutoVerified: true,
        },
        now,
      ),
    ).toBe(true);
    expect(
      kycAllowsOrders(
        { kycGraceUntil: null, kyc: null, isAutoVerified: false },
        now,
      ),
    ).toBe(false);
    // A partner side staff blocked or banned never gets orders, verified or not (owner, 2026-12-09).
    expect(
      kycAllowsOrders(
        {
          kycGraceUntil: null,
          kyc: { status: 'APPROVED' },
          isAutoVerified: true,
          partnerStatus: 'BANNED',
        },
        now,
      ),
    ).toBe(false);
    expect(
      kycAllowsOrders(
        {
          kycGraceUntil: null,
          kyc: { status: 'APPROVED' },
          partnerStatus: 'SUSPENDED',
        },
        now,
      ),
    ).toBe(false);
    expect(
      kycAllowsOrders(
        {
          kycGraceUntil: null,
          kyc: { status: 'APPROVED' },
          partnerStatus: 'ACTIVE',
        },
        now,
      ),
    ).toBe(true);
  });
  it('never a new partner before approval', () => {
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

function lastUpsert(prisma: { partnerKyc: { upsert: jest.Mock } }) {
  const calls = prisma.partnerKyc.upsert.mock.calls as Array<
    [{ update: Record<string, unknown> }]
  >;
  return calls[calls.length - 1][0];
}

describe('saving the form half way', () => {
  const draft = { fullName: ' Rahim ', postCode: '1207', nidNumber: '12 3456' };

  it('keeps what is typed and does not send it for review', async () => {
    const { service, prisma } = build();
    (prisma.partnerProfile as Record<string, jest.Mock>).update = jest.fn();
    await service.saveDraft(USER, draft);
    const call = lastUpsert(prisma);
    expect(call.update).toMatchObject({
      fullName: 'Rahim',
      nidNumber: '123456',
    });
    // Never sent: `submittedAt` is what keeps a draft out of the office's list.
    expect(call.update).not.toHaveProperty('submittedAt');
    expect(call.update).not.toHaveProperty('status');
  });

  it('leaves out what the step did not send, so an earlier step is not wiped', async () => {
    const { service, prisma } = build();
    (prisma.partnerProfile as Record<string, jest.Mock>).update = jest.fn();
    await service.saveDraft(USER, { postCode: '1207' });
    const call = lastUpsert(prisma);
    expect(call.update).toEqual({ postCode: '1207' });
  });

  it('refuses once the verification is approved', async () => {
    const { service } = build({ status: 'APPROVED' });
    await expect(service.saveDraft(USER, draft)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

function build(kyc: Record<string, unknown> | null = null, serviceAreas = 1) {
  const prisma = {
    partnerProfile: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'pp1',
        kycGraceUntil: null,
        // The account the profile is filled into when the KYC is sent: no name, no area, no address yet.
        user: {
          mobileNumber: '+8801700000000',
          name: null,
          districtId: null,
          upazilaId: null,
          profilePhoto: null,
          addresses: [],
        },
        kyc,
        _count: { serviceAreas },
      }),
      // A digital partner's bio, links and CV are written here, by their own send and by the office's entry.
      update: jest.fn().mockReturnValue('partner-profile'),
    },
    partnerKyc: {
      upsert: jest.fn().mockReturnValue('upsert'),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({}),
    },
    user: {
      update: jest.fn().mockReturnValue('user'),
      findUnique: jest.fn().mockResolvedValue({ profilePhoto: null }),
    },
    // The home address written from the KYC when the account has none.
    userAddress: { create: jest.fn().mockReturnValue('address') },
    partnerTermsAcceptance: {
      create: jest.fn().mockReturnValue('acceptance'),
    },
    partnerServiceArea: {
      deleteMany: jest.fn().mockReturnValue('clear-areas'),
      createMany: jest.fn().mockReturnValue('set-areas'),
    },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const locations = { isValidLocation: jest.fn().mockReturnValue(true) };
  // The terms in force are version 1 unless a test says otherwise.
  const terms = { current: jest.fn().mockResolvedValue({ version: 1 }) };
  return {
    service: new PartnerKycService(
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
  organizationName: 'Hamid Electric',
  nidFrontKey: key(USER, 1),
  nidBackKey: key(USER, 2),
  selfieKey: key(USER, 3),
  acceptTerms: true as const,
  termsVersion: '1',
  emergencyContacts: [
    { name: 'Karim', relation: 'Father', phone: '01811111111' },
    { name: 'Salma', relation: 'Mother', phone: '01922222222' },
  ],
};

describe('sending the verification', () => {
  it('saves it as waiting for review, with the family numbers stored as +880, and names a nameless account', async () => {
    const { service, prisma } = build();
    await service.submitMine(USER, form);
    const [[upsert]] = prisma.partnerKyc.upsert.mock.calls as [
      [{ create: Record<string, unknown> }],
    ];
    expect(upsert.create).toEqual(
      expect.objectContaining({
        status: 'PENDING',
        fullName: 'Rahim Uddin',
        // The company the partner owns or runs, asked with the NID (owner, 2026-12-29).
        organizationName: 'Hamid Electric',
        nidFrontUrl: key(USER, 1),
        emergencyContacts: [
          { name: 'Karim', relation: 'Father', phone: '+8801811111111' },
          { name: 'Salma', relation: 'Mother', phone: '+8801922222222' },
        ],
      }),
    );
    // The profile is filled from the form that was just sent (owner, 2026-12-10): name, area and home address.
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: USER },
      data: {
        name: 'Rahim Uddin',
        districtId: form.districtId,
        upazilaId: form.upazilaId,
      },
    });
    expect(prisma.userAddress.create).toHaveBeenCalledWith({
      data: {
        userId: USER,
        addressText: form.addressDetail.trim(),
        isDefault: true,
      },
    });
  });

  it('tells the office a verification is waiting, naming who sent it and where they come from', async () => {
    const { prisma } = build();
    const notifications = { notify: jest.fn().mockResolvedValue(undefined) };
    // Who sent it, then who in the office may answer it.
    (prisma.user as Record<string, jest.Mock>).findUnique = jest
      .fn()
      .mockResolvedValue({
        name: 'Rahim',
        mobileNumber: '+8801700000000',
        role: 'SPECIALIST',
      });
    (prisma.user as Record<string, jest.Mock>).findMany = jest
      .fn()
      .mockResolvedValue([
        { id: 'admin-1', role: 'ADMIN' },
        { id: 'counselor-1', role: 'COUNSELOR' },
      ]);
    const service = new PartnerKycService(
      prisma as never,
      { isValidLocation: () => true } as never,
      { current: () => Promise.resolve({ version: 1 }) } as never,
      notifications as never,
    );
    await service.submitMine(USER, form);
    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin-1',
        type: 'KYC',
        title: 'New verification request: Rahim (Specialist)',
      }),
    );
    // Counselors answer verifications too, so they hear about it as well.
    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'counselor-1' }),
    );
  });

  it('never overwrites a name, an area or an address the partner already has', async () => {
    const { service, prisma } = build();
    prisma.partnerProfile.findUnique.mockResolvedValue({
      id: 'pp1',
      kycGraceUntil: null,
      user: {
        mobileNumber: '+8801700000000',
        name: 'Old Name',
        districtId: 5,
        upazilaId: 55,
        addresses: [{ id: 'a1' }],
      },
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

  it("refuses the partner's own number or the same number twice as emergency contacts", async () => {
    const own = [
      { name: 'Me', relation: 'Self', phone: '01700000000' },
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
    const [[upsert]] = prisma.partnerKyc.upsert.mock.calls as [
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
    const [[upsert]] = prisma.partnerKyc.upsert.mock.calls as [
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
  it('show to their owner and to an admin, never to another partner', () => {
    const { service } = build();
    expect(
      service.filePath(key(USER, 1), { id: USER, role: 'PARTNER' }),
    ).toContain(key(USER, 1));
    expect(
      service.filePath(key(USER, 1), { id: 'admin', role: 'ADMIN' }),
    ).toContain(key(USER, 1));
    expect(() =>
      service.filePath(key(USER, 1), { id: OTHER, role: 'PARTNER' }),
    ).toThrow(ForbiddenException);
  });
});

describe('the form started from what the account already holds', () => {
  it('sends the account address and picture back with the verification', async () => {
    const { service, prisma } = build();
    prisma.partnerProfile.findUnique.mockResolvedValue({
      id: 'pp1',
      kycGraceUntil: null,
      user: {
        mobileNumber: '+8801700000000',
        name: 'Tanvir',
        districtId: 5,
        upazilaId: 55,
        profilePhoto: 'http://localhost/uploads/profile-photos/a.jpg',
        addresses: [{ id: 'a1', addressText: 'Village, road, house' }],
      },
      kyc: null,
      _count: { serviceAreas: 0 },
    });
    const mine = await service.findMine(USER);
    expect(mine.accountDistrictId).toBe(5);
    expect(mine.accountUpazilaId).toBe(55);
    expect(mine.accountAddress).toBe('Village, road, house');
    expect(mine.accountPhoto).toContain('a.jpg');
  });

  it("copies the account's picture into the private store as the KYC photo", async () => {
    const { service, prisma } = build();
    mkdirSync(PROFILE_PHOTO_DIR, { recursive: true });
    const name = 'kyc-spec-photo.jpg';
    writeFileSync(join(PROFILE_PHOTO_DIR, name), 'x');
    prisma.user.findUnique.mockResolvedValue({
      profilePhoto: `http://localhost/uploads/profile-photos/${name}`,
    });
    const { key: copied } = await service.photoFromProfilePicture(USER);
    expect(kycFileOwner(copied)).toBe(USER);
    expect(existsSync(join(KYC_FILE_DIR, copied))).toBe(true);
    rmSync(join(KYC_FILE_DIR, copied), { force: true });
    rmSync(join(PROFILE_PHOTO_DIR, name), { force: true });
  });

  it('refuses when there is no picture on the account, or it is not a picture', async () => {
    const { service, prisma } = build();
    await expect(service.photoFromProfilePicture(USER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    prisma.user.findUnique.mockResolvedValue({
      profilePhoto: '/uploads/profile-photos/../../etc/passwd',
    });
    await expect(service.photoFromProfilePicture(USER)).rejects.toBeInstanceOf(
      BadRequestException,
    );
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
    prisma.partnerKyc.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.review('k1', { status: 'APPROVED' }, 'admin'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('a client applying to be a partner on the same number', () => {
  it('gets a partner side (no orders, no grace) so they can fill in the KYC', async () => {
    const { service, prisma } = build();
    (prisma.partnerProfile as Record<string, jest.Mock>).upsert = jest
      .fn()
      .mockResolvedValue({});
    await service.apply(USER);
    expect(
      (prisma.partnerProfile as Record<string, jest.Mock>).upsert,
    ).toHaveBeenCalledWith({
      where: { userId: USER },
      create: { userId: USER, kind: 'HOME' },
      update: { kind: 'HOME' },
    });
  });

  it('keeps the kind they chose, so the digital form opens (docs/digital-service.md)', async () => {
    const { service, prisma } = build();
    (prisma.partnerProfile as Record<string, jest.Mock>).upsert = jest
      .fn()
      .mockResolvedValue({});
    await service.apply(USER, 'DIGITAL');
    expect(
      (prisma.partnerProfile as Record<string, jest.Mock>).upsert,
    ).toHaveBeenCalledWith({
      where: { userId: USER },
      create: { userId: USER, kind: 'DIGITAL' },
      update: { kind: 'DIGITAL' },
    });
  });
});

describe('the partner terms', () => {
  it('records when and which version the partner accepted, with every send', async () => {
    const { service, prisma } = build();
    await service.submitMine(USER, form);
    const [[upsert]] = prisma.partnerKyc.upsert.mock.calls as [
      [{ create: Record<string, unknown> }],
    ];
    expect(upsert.create.termsVersion).toBe('1');
    expect(prisma.partnerTermsAcceptance.create).toHaveBeenCalledWith({
      data: { partnerId: 'pp1', version: 1 },
    });
    expect(upsert.create.termsAcceptedAt).toBeInstanceOf(Date);
  });
});

describe('terms changed while the form was open', () => {
  it('refuses the send, so the partner reads and accepts the new version first', async () => {
    const { service, terms, prisma } = build();
    terms.current.mockResolvedValue({ version: 2 });
    await expect(service.submitMine(USER, form)).rejects.toThrow(
      'terms have changed',
    );
    expect(prisma.partnerKyc.upsert).not.toHaveBeenCalled();
  });
});

describe('an admin filling in and verifying a KYC for a partner', () => {
  // The admin's form: the partner's own fields without the terms (the partner accepts those themselves).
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
    const [[upsert]] = prisma.partnerKyc.upsert.mock.calls as [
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
    expect(prisma.partnerServiceArea.createMany).toHaveBeenCalledWith({
      data: [{ partnerId: 'pp1', districtId: 1, upazilaId: 9 }],
    });
    expect(prisma.partnerTermsAcceptance.create).not.toHaveBeenCalled();
  });

  it('needs a work area when the partner has none', async () => {
    await expect(
      build(null, 0).service.verifyForMember(USER, adminForm, 'admin-1'),
    ).rejects.toThrow('area');
  });

  it('only takes pictures uploaded for this partner', async () => {
    await expect(
      build().service.verifyForMember(
        USER,
        { ...adminForm, nidFrontKey: key(OTHER, 4) },
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('an admin verifying a digital partner', () => {
  it('asks for no work area: a digital partner takes orders from anywhere', async () => {
    const { service, prisma } = build();
    prisma.partnerProfile.findUnique.mockResolvedValue({
      id: 'pp1',
      kycGraceUntil: null,
      kind: 'DIGITAL',
      user: {
        mobileNumber: '+8801700000000',
        name: 'Rahim Uddin',
        districtId: 1,
        upazilaId: 9,
        profilePhoto: null,
        addresses: [{ id: 'a1', addressText: 'House 1' }],
      },
      kyc: null,
      _count: { serviceAreas: 0 },
    });
    await expect(
      service.verifyForMember(
        USER,
        { ...form, serviceAreas: [], cvLink: 'https://cv.example.com/r.pdf' },
        'admin',
      ),
    ).resolves.toBeDefined();
  });

  /*
   * The office fills in the partner's own form, so it is held to the partner's own rules: a digital partner is
   * asked for a CV, and an admin typing the form may not skip it (owner, 2026-12-30).
   */
  it('asks the office for the CV the partner would be asked for', async () => {
    const { service, prisma } = build();
    prisma.partnerProfile.findUnique.mockResolvedValue({
      id: 'pp1',
      kycGraceUntil: null,
      kind: 'DIGITAL',
      cvLink: null,
      cvFileKey: null,
      user: {
        mobileNumber: '+8801700000000',
        name: 'Rahim Uddin',
        districtId: 1,
        upazilaId: 9,
        profilePhoto: null,
        addresses: [{ id: 'a1', addressText: 'House 1' }],
      },
      kyc: null,
      _count: { serviceAreas: 0 },
    });
    await expect(
      service.verifyForMember(USER, { ...form, serviceAreas: [] }, 'admin'),
    ).rejects.toThrow('CV');
  });
});

describe('an admin accepting the partner terms on the partner’s behalf', () => {
  const adminForm = Object.fromEntries(
    Object.entries(form).filter(
      ([field]) => field !== 'acceptTerms' && field !== 'termsVersion',
    ),
  ) as Omit<typeof form, 'acceptTerms' | 'termsVersion'>;
  const areas = [{ districtId: 1, upazilaId: 9 }];

  it('records the acceptance and its version', async () => {
    const { service, prisma } = build();
    jest.spyOn(service, 'findForMember').mockResolvedValue({} as never);
    await service.verifyForMember(
      USER,
      {
        ...adminForm,
        serviceAreas: areas,
        acceptTerms: true,
        termsVersion: '1',
      },
      'admin-1',
    );
    const [[upsert]] = prisma.partnerKyc.upsert.mock.calls as [
      [{ create: Record<string, unknown> }],
    ];
    expect(upsert.create).toHaveProperty('termsAcceptedAt');
    expect(upsert.create.termsVersion).toBe('1');
    expect(prisma.partnerTermsAcceptance.create).toHaveBeenCalledWith({
      data: { partnerId: 'pp1', version: 1 },
    });
  });

  it('refuses a version that is no longer the one in force', async () => {
    const { service } = build();
    jest.spyOn(service, 'findForMember').mockResolvedValue({} as never);
    await expect(
      service.verifyForMember(
        USER,
        {
          ...adminForm,
          serviceAreas: areas,
          acceptTerms: true,
          termsVersion: '0',
        },
        'admin-1',
      ),
    ).rejects.toThrow('partner terms have changed');
  });
});

describe('the office opening a partner side for an existing account', () => {
  function build(role: string | null) {
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(role ? { role } : null) },
      partnerProfile: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn(),
      },
    };
    const service = new PartnerKycService(
      prisma as never,
      {} as never,
      {} as never,
    );
    jest.spyOn(service, 'findForMember').mockResolvedValue({} as never);
    return { service, prisma };
  }

  it('gives a specialist a partner side without touching their role', async () => {
    const { service, prisma } = build('SPECIALIST');
    await service.applyForMember(USER);
    expect(prisma.partnerProfile.upsert).toHaveBeenCalledWith({
      where: { userId: USER },
      create: { userId: USER, kind: 'HOME' },
      update: { kind: 'HOME' },
    });
  });

  // The office picks Home & Field or Digital on the same tabs the partner picks on (owner, 2026-12-30).
  it('opens it as the kind the office picked', async () => {
    const { service, prisma } = build('CLIENT');
    await service.applyForMember(USER, 'DIGITAL' as never);
    expect(prisma.partnerProfile.upsert).toHaveBeenCalledWith({
      where: { userId: USER },
      create: { userId: USER, kind: 'DIGITAL' },
      update: { kind: 'DIGITAL' },
    });
  });

  it('leaves an approved partner on the kind they were approved with', async () => {
    const { service, prisma } = build('PARTNER');
    prisma.partnerProfile.findUnique.mockResolvedValue({
      kyc: { status: 'APPROVED' },
    });
    await service.applyForMember(USER, 'DIGITAL' as never);
    expect(prisma.partnerProfile.upsert).toHaveBeenCalledWith({
      where: { userId: USER },
      create: { userId: USER, kind: 'DIGITAL' },
      update: {},
    });
  });

  it('refuses an office account', async () => {
    await expect(
      build('COUNSELOR').service.applyForMember(USER),
    ).rejects.toThrow('partner side');
  });

  it('refuses an account that does not exist', async () => {
    await expect(build(null).service.applyForMember(USER)).rejects.toThrow(
      'Member not found',
    );
  });
});
