import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { counselorMay } from '../auth/counselor-permissions';
import { NotificationsService } from '../notifications/notifications.service';
import { KycStatus, Prisma, ServiceKind, UserRole } from '@prisma/client';
import { existsSync, mkdirSync } from 'fs';
import { copyFile } from 'fs/promises';
import { randomUUID } from 'crypto';
import { basename, extname, join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { phoneLookupVariants } from '../../common/phone';
import { LocationsService } from '../locations/locations.service';
import { PartnerTermsService } from '../partner-terms/partner-terms.service';
import { PROFILE_PHOTO_DIR } from '../uploads/profile-photo';
import { draftKycFields, draftPartnerFields } from './kyc-draft';
import {
  AdminVerifyPartnerKycDto,
  ReviewPartnerKycDto,
  SaveKycDraftDto,
  SubmitPartnerKycDto,
} from './dto/partner-kyc.dto';

/** The form fields both the partner's own send and an admin's entry carry. */
type KycFormFields = Omit<
  SubmitPartnerKycDto,
  'acceptTerms' | 'termsVersion' | 'contactPhone'
>;
import {
  KYC_FILE_DIR,
  isValidNid,
  kycAllowsOrders,
  kycFileOwner,
  normalizeBdMobile,
} from './kyc-rules';

/** How the person who sent a verification is named in the office's bell line. */
const ROLE_WORD: Record<string, string> = {
  [UserRole.CLIENT]: 'Client',
  [UserRole.SPECIALIST]: 'Specialist',
  [UserRole.PARTNER]: 'Partner',
};

/** Staff who may look at a partner's KYC (their NID and family numbers). Only an ADMIN approves or rejects. */
const KYC_VIEWER_ROLES: string[] = [UserRole.ADMIN, UserRole.MANAGER];

const KYC_SELECT = {
  id: true,
  status: true,
  fullName: true,
  fatherName: true,
  motherName: true,
  gender: true,
  contactPhone: true,
  districtId: true,
  upazilaId: true,
  postCode: true,
  addressDetail: true,
  nidNumber: true,
  tradeLicenseNo: true,
  organizationName: true,
  nidFrontUrl: true,
  nidBackUrl: true,
  selfieUrl: true,
  emergencyContacts: true,
  submittedAt: true,
  termsAcceptedAt: true,
  termsVersion: true,
  reviewedAt: true,
  rejectReason: true,
} satisfies Prisma.PartnerKycSelect;

/*
 * A partner's identity check: name, home address, NID number and both sides of the card, their photo, and two or
 * three family members to call when they cannot be reached. The partner sends it (PENDING); an admin approves or
 * rejects it with a reason, and the partner can fix and send it again. Until it is approved a new partner gets no
 * orders; partners who were working before KYC was required keep getting them through their grace period.
 */
/** A digital partner may add work links (portfolio, LinkedIn, GitHub...). All optional (owner, 2026-12-12). */
const MAX_PORTFOLIO_LINKS = 6;

const isWebLink = (value: string) => /^https?:\/\/\S+$/i.test(value.trim());

/** The links as they are kept: trimmed, empty ones dropped, each a real web link, at most six. */
function cleanLinks(links: string[] | undefined): string[] {
  const kept = (links ?? []).map((link) => link.trim()).filter(Boolean);
  if (kept.some((link) => !isWebLink(link)))
    throw new BadRequestException(
      'Every link must start with http:// or https://',
    );
  return kept.slice(0, MAX_PORTFOLIO_LINKS);
}

@Injectable()
export class PartnerKycService {
  private readonly logger = new Logger(PartnerKycService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly locations: LocationsService,
    private readonly terms: PartnerTermsService,
    // Optional so the service can be built without it (unit tests); a missing bell never blocks a verification.
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * A verification was sent: the office hears about it (owner, 2026-12-17). It reaches everyone who may answer it —
   * admins and counselors — in their bell, so a request that came in while they were away is still waiting there.
   * Best effort: it runs after the form is saved, and a failure here never loses the verification.
   */
  private async tellStaffAboutRequest(userId: string) {
    if (!this.notifications) return;
    try {
      const [member, staff] = await Promise.all([
        this.prisma.user.findUnique({
          where: { id: userId },
          select: { name: true, mobileNumber: true, role: true },
        }),
        this.prisma.user.findMany({
          where: {
            role: { in: [UserRole.ADMIN, UserRole.COUNSELOR] },
            status: 'ACTIVE',
          },
          select: { id: true, role: true },
        }),
      ]);
      if (!member) return;
      // "Rahim (Specialist)" or just the number, so staff know at once who is waiting and where they come from.
      const who = [
        member.name?.trim() || member.mobileNumber,
        ROLE_WORD[member.role] ? `(${ROLE_WORD[member.role]})` : null,
      ]
        .filter(Boolean)
        .join(' ');
      for (const person of staff) {
        if (
          person.role === UserRole.COUNSELOR &&
          !counselorMay(person.role, 'canReviewKyc')
        )
          continue;
        await this.notifications.notify({
          userId: person.id,
          type: 'KYC',
          title: `New verification request: ${who}`,
          body: 'Open the partners list and tap the "Verification request" chip to approve or reject it.',
        });
      }
    } catch (error) {
      this.logger.warn(
        `Verification request alert not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async partnerOf(userId: string) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        kycGraceUntil: true,
        isAutoVerified: true,
        // Which kind of partner this is (docs/digital-service.md): the form follows it.
        kind: true,
        bio: true,
        experienceYears: true,
        portfolioLinks: true,
        cvLink: true,
        cvFileKey: true,
        // Also what the account's profile is filled from when the KYC is sent (owner, 2026-12-10), and what the
        // form starts filled in with when a client applies (owner, 2026-12-29): their address and picture are
        // already on the account, so nobody types or uploads them twice.
        user: {
          select: {
            mobileNumber: true,
            name: true,
            districtId: true,
            upazilaId: true,
            profilePhoto: true,
            addresses: {
              take: 1,
              orderBy: { isDefault: 'desc' },
              select: { id: true, addressText: true },
            },
          },
        },
        kyc: { select: KYC_SELECT },
        _count: { select: { serviceAreas: true } },
      },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');
    return partner;
  }

  /** The partner's own page: their KYC (null before the first send), whether they may get orders, and until when. */
  async findMine(userId: string) {
    const partner = await this.partnerOf(userId);
    return {
      kyc: partner.kyc,
      canReceiveOrders: kycAllowsOrders({
        kycGraceUntil: partner.kycGraceUntil,
        kyc: partner.kyc,
        isAutoVerified: partner.isAutoVerified,
      }),
      graceUntil:
        partner.kyc?.status === KycStatus.APPROVED
          ? null
          : partner.kycGraceUntil,
      hasServiceAreas: partner._count.serviceAreas > 0,
      kind: partner.kind,
      bio: partner.bio,
      experienceYears: partner.experienceYears,
      portfolioLinks: partner.portfolioLinks,
      cvLink: partner.cvLink,
      cvFileKey: partner.cvFileKey,
      accountName: partner.user.name,
      // The login number, to start the form's phone field with.
      accountPhone: partner.user.mobileNumber,
      // What the account already holds, so a client applying does not type their address again or upload the
      // picture they have already given (owner, 2026-12-29). The form uses these only where it is still empty.
      accountDistrictId: partner.user.districtId,
      accountUpazilaId: partner.user.upazilaId,
      accountAddress: partner.user.addresses[0]?.addressText ?? null,
      accountPhoto: partner.user.profilePhoto,
    };
  }

  /**
   * "Your photo" filled from the picture already on the account (owner, 2026-12-29). A KYC picture is private and
   * must be the person's own upload, so the profile picture is *copied* into the private store under a key of
   * theirs; the public one stays exactly where it is.
   */
  async photoFromProfilePicture(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { profilePhoto: true },
    });
    const name = user?.profilePhoto ? basename(user.profilePhoto) : '';
    const extension = extname(name).toLowerCase();
    // The name as it was stored, nothing else: never a path, and only the picture kinds a KYC photo may be.
    if (
      !/^[\w.-]+$/.test(name) ||
      !['.jpg', '.jpeg', '.png', '.webp'].includes(extension)
    )
      throw new BadRequestException('There is no profile picture to use');
    const source = join(PROFILE_PHOTO_DIR, name);
    if (!existsSync(source))
      throw new BadRequestException('There is no profile picture to use');
    const key = `${userId}_${randomUUID()}${extension}`;
    mkdirSync(KYC_FILE_DIR, { recursive: true });
    await copyFile(source, join(KYC_FILE_DIR, key));
    return { key };
  }

  /**
   * A client starts becoming a partner on the same number: they get a partner side (no orders, no grace) so they
   * can fill in the KYC. They stay a client; once an admin approves, Switch Account can take them to partner.
   * Safe to call again.
   */
  async apply(userId: string, kind: ServiceKind = ServiceKind.HOME) {
    const existing = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: { kyc: { select: { status: true } } },
    });
    await this.prisma.partnerProfile.upsert({
      where: { userId },
      create: { userId, kind },
      // Applying again before the office has approved anything may still change the kind; once approved it is
      // fixed, and only the office can move it.
      update: existing?.kyc?.status === KycStatus.APPROVED ? {} : { kind },
    });
    return this.findMine(userId);
  }

  /**
   * Saves the form half way (owner, 2026-12-17): a step's Save button keeps what is typed so far, so the applicant
   * can stop and carry on later from the next step. Nothing is checked and nothing is sent: the row keeps
   * `submittedAt` null, which is what keeps it out of the office's review list, and every rule is applied when the
   * form is actually sent. An approved verification is locked, as everywhere else.
   */
  async saveDraft(userId: string, dto: SaveKycDraftDto) {
    await this.writeDraft(userId, dto);
    return this.findMine(userId);
  }

  /**
   * The same save, done by the office on a member's behalf: the office fills in the very same form, so it keeps
   * what is typed between steps the very same way (owner, 2026-12-30).
   */
  async saveDraftForMember(memberUserId: string, dto: SaveKycDraftDto) {
    await this.writeDraft(memberUserId, dto);
    return this.findForMember(memberUserId);
  }

  private async writeDraft(userId: string, dto: SaveKycDraftDto) {
    const partner = await this.partnerOf(userId);
    if (partner.kyc?.status === KycStatus.APPROVED)
      throw new ConflictException(
        'Your verification is approved. Contact support to change it.',
      );
    const kycFields = draftKycFields(dto);
    const partnerFields = draftPartnerFields(dto);
    await this.prisma.$transaction([
      this.prisma.partnerKyc.upsert({
        where: { partnerId: partner.id },
        create: {
          ...(kycFields as Prisma.PartnerKycUncheckedCreateInput),
          partnerId: partner.id,
          contactPhone: partner.user.mobileNumber,
        },
        update: kycFields,
      }),
      this.prisma.partnerProfile.update({
        where: { id: partner.id },
        data: partnerFields,
      }),
    ]);
  }

  /** Sends (or sends again) the form. An approved KYC is locked: a change goes through support. */
  async submitMine(userId: string, dto: SubmitPartnerKycDto) {
    const partner = await this.partnerOf(userId);
    if (partner.kyc?.status === KycStatus.APPROVED)
      throw new ConflictException(
        'Your verification is already approved. Contact support to change it.',
      );
    // A digital partner works everywhere, so no area is asked of them (docs/digital-service.md). What is asked
    // instead: their work links and a CV (owner, 2026-12-12).
    const isDigital = partner.kind === ServiceKind.DIGITAL;
    if (!isDigital && partner._count.serviceAreas === 0)
      throw new BadRequestException('Choose at least one area where you work');
    const links = isDigital ? cleanLinks(dto.portfolioLinks) : [];
    if (isDigital) {
      if (!dto.cvLink?.trim() && !dto.cvFileKey?.trim())
        throw new BadRequestException('Give a CV link or upload your CV');
      if (dto.cvLink?.trim() && !isWebLink(dto.cvLink))
        throw new BadRequestException(
          'The CV link must start with http:// or https://',
        );
    }

    const fields = this.checkedForm(dto, userId, partner.user.mobileNumber);
    // The terms they accepted must be the ones in force: if the admin published new ones while the form was open,
    // they read and accept those first.
    const terms = await this.terms.current();
    // No terms published yet: there is nothing to accept, so a verification cannot be sent (owner, 2026-12-17).
    if (!terms)
      throw new ConflictException(
        'The partner terms have not been published yet. Please try again once the office has published them.',
      );
    if (dto.termsVersion.trim() !== String(terms.version)) {
      throw new ConflictException(
        'The partner terms have changed. Read the new version and accept it to send.',
      );
    }
    const data = {
      ...fields,
      status: KycStatus.PENDING,
      submittedAt: new Date(),
      // Every send is a fresh acceptance of the terms shown just before it.
      termsAcceptedAt: new Date(),
      termsVersion: String(terms.version),
      reviewedAt: null,
      reviewedById: null,
      rejectReason: null,
    };

    await this.prisma.$transaction([
      this.prisma.partnerKyc.upsert({
        where: { partnerId: partner.id },
        create: { partnerId: partner.id, ...data },
        update: data,
      }),
      // The acceptance of the terms they just read, kept as proof.
      this.prisma.partnerTermsAcceptance.create({
        data: { partnerId: partner.id, version: terms.version },
      }),
      // The profile is filled from this form, so it never has to be typed again.
      ...this.profileFromKyc(userId, partner.user, fields),
      // A digital partner says what they are good at, and shows it, instead of saying where they work.
      ...(isDigital
        ? [
            this.prisma.partnerProfile.update({
              where: { id: partner.id },
              data: {
                ...(dto.bio !== undefined
                  ? { bio: dto.bio.trim() || null }
                  : {}),
                ...(dto.experienceYears !== undefined
                  ? { experienceYears: dto.experienceYears }
                  : {}),
                portfolioLinks: links,
                cvLink: dto.cvLink?.trim() || null,
                cvFileKey: dto.cvFileKey?.trim() || null,
              },
            }),
          ]
        : []),
    ]);
    await this.tellStaffAboutRequest(userId);
    return this.findMine(userId);
  }

  /**
   * The form checked and cleaned, the same for the partner's own send and an admin's entry: home address, NID,
   * the three pictures (uploaded for `fileOwnerId`), and the family numbers. The phone is always the login number.
   */
  private checkedForm(
    dto: KycFormFields,
    fileOwnerId: string,
    loginNumber: string,
  ) {
    if (!this.locations.isValidLocation(dto.districtId, dto.upazilaId))
      throw new BadRequestException(
        'Please choose a valid district and upazila',
      );
    if (!/^\d{4}$/.test(dto.postCode.trim()))
      throw new BadRequestException('The post code must be 4 digits');

    const nidNumber = dto.nidNumber.replace(/\s/g, '');
    if (!isValidNid(nidNumber))
      throw new BadRequestException(
        'The NID number must be 10, 13 or 17 digits',
      );

    for (const key of [dto.nidFrontKey, dto.nidBackKey, dto.selfieKey])
      this.assertOwnFile(key, fileOwnerId);
    if (new Set([dto.nidFrontKey, dto.nidBackKey, dto.selfieKey]).size < 3)
      throw new BadRequestException(
        'The NID front, back and the photo must be three different pictures',
      );

    // Family numbers must be other people, never the partner's own (login) number.
    const emergencyContacts = this.checkedContacts(dto, [loginNumber]);
    return {
      fullName: dto.fullName.trim(),
      fatherName: dto.fatherName.trim(),
      motherName: dto.motherName.trim(),
      gender: dto.gender,
      contactPhone: loginNumber,
      districtId: dto.districtId,
      upazilaId: dto.upazilaId,
      postCode: dto.postCode.trim(),
      addressDetail: dto.addressDetail.trim(),
      nidNumber,
      tradeLicenseNo: dto.tradeLicenseNo?.trim() || null,
      organizationName: dto.organizationName.trim(),
      nidFrontUrl: dto.nidFrontKey,
      nidBackUrl: dto.nidBackKey,
      selfieUrl: dto.selfieKey,
      emergencyContacts: emergencyContacts as unknown as Prisma.InputJsonValue,
    };
  }

  /**
   * Admin: fill in a partner's whole KYC (NID, pictures, address, family numbers, work areas) and verify it at once,
   * e.g. to get a partner working right away before they have opened the app. Approved on save; the partner is
   * asked to read and accept the partner terms themselves on their first visit (their acceptance is not invented).
   */
  async verifyForMember(
    memberUserId: string,
    dto: AdminVerifyPartnerKycDto,
    adminId: string,
  ) {
    const partner = await this.partnerOf(memberUserId);
    const areas = [
      ...new Map(
        (dto.serviceAreas ?? []).map((area) => [area.upazilaId, area]),
      ).values(),
    ];
    if (
      areas.some(
        (area) =>
          !this.locations.isValidLocation(area.districtId, area.upazilaId),
      )
    )
      throw new BadRequestException(
        'One of the work areas does not belong to its district',
      );
    // A digital partner delivers online and takes orders from anywhere, so no area is asked of them
    // (docs/digital-service.md; owner, 2026-12-29: the office could not verify one at all without inventing one).
    const isDigital = partner.kind === ServiceKind.DIGITAL;
    if (!isDigital && areas.length === 0 && partner._count.serviceAreas === 0)
      throw new BadRequestException(
        'Choose at least one area where this partner works',
      );
    /*
     * The office fills in the same form the partner fills in, so it is held to the same rules: nothing may be
     * skipped because an admin is typing it (owner, 2026-12-30). A digital partner's CV and links were asked of
     * the partner but not of the office, which is the one place the two could come out different.
     */
    const links = isDigital ? cleanLinks(dto.portfolioLinks) : [];
    if (isDigital) {
      const cvLink = dto.cvLink?.trim() || partner.cvLink;
      const cvFileKey = dto.cvFileKey?.trim() || partner.cvFileKey;
      if (!cvLink && !cvFileKey)
        throw new BadRequestException('Give a CV link or upload their CV');
      if (dto.cvLink?.trim() && !isWebLink(dto.cvLink))
        throw new BadRequestException(
          'The CV link must start with http:// or https://',
        );
    }

    const fields = this.checkedForm(
      dto,
      memberUserId,
      partner.user.mobileNumber,
    );
    // The office read the partner terms with them and accepted on their behalf (owner, 2026-12-10). They must be
    // the terms in force, as for the partner's own send. Not accepted here: the partner accepts on their first
    // visit, as before.
    let terms: { version: string | number } | null = null;
    if (dto.acceptTerms) {
      terms = await this.terms.current();
      if (!terms)
        throw new ConflictException(
          "The partner terms have not been published yet. Publish them before accepting on a partner's behalf.",
        );
      if ((dto.termsVersion ?? '').trim() !== String(terms.version))
        throw new ConflictException(
          'The partner terms have changed. Read the new version and accept it to verify.',
        );
    }
    const now = new Date();
    const data = {
      ...fields,
      status: KycStatus.APPROVED,
      submittedAt: now,
      reviewedAt: now,
      reviewedById: adminId,
      rejectReason: null,
      ...(terms
        ? { termsAcceptedAt: now, termsVersion: String(terms.version) }
        : {}),
    };

    await this.prisma.$transaction([
      ...(areas.length > 0
        ? [
            this.prisma.partnerServiceArea.deleteMany({
              where: { partnerId: partner.id },
            }),
            this.prisma.partnerServiceArea.createMany({
              data: areas.map(({ districtId, upazilaId }) => ({
                partnerId: partner.id,
                districtId,
                upazilaId,
              })),
            }),
          ]
        : []),
      this.prisma.partnerKyc.upsert({
        where: { partnerId: partner.id },
        create: { partnerId: partner.id, ...data },
        update: data,
      }),
      // The acceptance the office took with the partner, kept as proof like the partner's own.
      ...(terms
        ? [
            this.prisma.partnerTermsAcceptance.create({
              data: { partnerId: partner.id, version: Number(terms.version) },
            }),
          ]
        : []),
      ...this.profileFromKyc(memberUserId, partner.user, fields),
      // A digital partner says what they are good at, and shows it, instead of saying where they work. The same
      // write as the partner's own send, so the office's entry leaves the profile in the same state.
      ...(isDigital
        ? [
            this.prisma.partnerProfile.update({
              where: { id: partner.id },
              data: {
                ...(dto.bio !== undefined
                  ? { bio: dto.bio.trim() || null }
                  : {}),
                ...(dto.experienceYears !== undefined
                  ? { experienceYears: dto.experienceYears }
                  : {}),
                ...(dto.portfolioLinks !== undefined
                  ? { portfolioLinks: links }
                  : {}),
                ...(dto.cvLink !== undefined
                  ? { cvLink: dto.cvLink.trim() || null }
                  : {}),
                ...(dto.cvFileKey !== undefined
                  ? { cvFileKey: dto.cvFileKey.trim() || null }
                  : {}),
              },
            }),
          ]
        : []),
    ]);
    return this.findForMember(memberUserId);
  }

  /**
   * The office opens a partner side for someone who already has an account (owner, 2026-12-10: "Switch to
   * Partner" on a specialist). The same thing `apply` does for a client, done on their behalf, so the whole
   * partner form can then be filled in and verified for them. Their own side (specialist or client) is left
   * exactly as it is: the role changes only when they use Switch Account. Safe to call again.
   */
  async applyForMember(
    memberUserId: string,
    kind: ServiceKind = ServiceKind.HOME,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: memberUserId },
      select: { role: true },
    });
    if (!user) throw new NotFoundException('Member not found');
    const canHavePartnerSide: UserRole[] = [
      UserRole.CLIENT,
      UserRole.SPECIALIST,
      UserRole.PARTNER,
    ];
    if (!canHavePartnerSide.includes(user.role))
      throw new BadRequestException(
        'Only a client or a specialist can be given a partner side',
      );
    // The office picks Home & Field or Digital on the same tabs the partner picks on; an approved verification
    // keeps the kind it was approved with, exactly as `apply` does.
    const existing = await this.prisma.partnerProfile.findUnique({
      where: { userId: memberUserId },
      select: { kyc: { select: { status: true } } },
    });
    await this.prisma.partnerProfile.upsert({
      where: { userId: memberUserId },
      create: { userId: memberUserId, kind },
      update: existing?.kyc?.status === KycStatus.APPROVED ? {} : { kind },
    });
    return this.findForMember(memberUserId);
  }

  /**
   * The account's profile, filled from the KYC just sent (owner, 2026-12-10): the verification asks for everything
   * the profile holds, so nobody should have to type it twice. Only empty places are filled — a name, an area or an
   * address the person already set is never overwritten. The NID pictures stay private: they never become the
   * profile photo.
   */
  private profileFromKyc(
    userId: string,
    user: {
      name: string | null;
      districtId: number | null;
      upazilaId: number | null;
      addresses: Array<{ id: string }>;
    },
    fields: {
      fullName: string;
      districtId: number;
      upazilaId: number;
      addressDetail: string;
    },
  ) {
    const data = {
      ...(user.name?.trim() ? {} : { name: fields.fullName }),
      ...(user.districtId && user.upazilaId
        ? {}
        : { districtId: fields.districtId, upazilaId: fields.upazilaId }),
    };
    const writes: Prisma.PrismaPromise<unknown>[] = [];
    if (Object.keys(data).length > 0)
      writes.push(this.prisma.user.update({ where: { id: userId }, data }));
    if (user.addresses.length === 0 && fields.addressDetail.trim())
      writes.push(
        this.prisma.userAddress.create({
          data: {
            userId,
            addressText: fields.addressDetail.trim(),
            isDefault: true,
          },
        }),
      );
    return writes;
  }

  /** Two or three different family numbers, none of them the partner's own. Stored as +8801XXXXXXXXX. */
  private checkedContacts(
    dto: Pick<KycFormFields, 'emergencyContacts'>,
    ownNumbers: Array<string | null>,
  ) {
    const own = new Set(
      ownNumbers.flatMap((number) =>
        number ? phoneLookupVariants(number) : [],
      ),
    );
    const contacts = dto.emergencyContacts.map((contact) => {
      const phone = normalizeBdMobile(contact.phone);
      if (!phone)
        throw new BadRequestException(
          `"${contact.phone}" is not a valid mobile number`,
        );
      if (own.has(phone))
        throw new BadRequestException(
          'An emergency contact must be someone else, not your own number',
        );
      return {
        name: contact.name.trim(),
        relation: contact.relation.trim(),
        phone,
      };
    });
    if (
      new Set(contacts.map((contact) => contact.phone)).size < contacts.length
    )
      throw new BadRequestException(
        'Each emergency contact needs a different number',
      );
    return contacts;
  }

  /** A key from POST /me/documents by this same user, still on disk. */
  private assertOwnFile(key: string, userId: string) {
    if (kycFileOwner(key) !== userId || !existsSync(join(KYC_FILE_DIR, key))) {
      throw new BadRequestException(
        'Upload the pictures again: one of them was not found',
      );
    }
  }

  /** Where a private KYC picture is on disk, if the asker may see it: its owner, or an admin / manager. */
  filePath(key: string, actor: { id: string; role: string }) {
    const owner = kycFileOwner(key);
    if (!owner) throw new NotFoundException('File not found');
    if (
      owner !== actor.id &&
      !KYC_VIEWER_ROLES.includes(actor.role) &&
      !counselorMay(actor.role, 'canViewKyc')
    )
      throw new ForbiddenException('You cannot see this file');
    const path = join(KYC_FILE_DIR, key);
    if (!existsSync(path)) throw new NotFoundException('File not found');
    return path;
  }

  /** Staff: one partner's KYC by their user id, with their phone (null when they never sent one). */
  /** Verifications sent and waiting for an admin (a saved but unsent form does not count). */
  async countRequests() {
    const count = await this.prisma.partnerKyc.count({
      where: { status: KycStatus.PENDING, submittedAt: { not: null } },
    });
    return { count };
  }

  /*
   * What the office sees of a member's verification. Exactly what the partner's own form reads of theirs
   * (`findMine`), because it IS the same form filled in on their behalf (owner, 2026-12-30): the kind of partner,
   * the digital profile and what the account already holds were missing here, so the office's form could not show
   * the Home & Field / Digital tabs or start half filled in the way the partner's own does.
   */
  async findForMember(memberUserId: string) {
    const mine = await this.findMine(memberUserId).catch(() => {
      throw new NotFoundException('Partner not found');
    });
    return { ...mine, mobileNumber: mine.accountPhone };
  }

  /** Admin: approve, or reject with the reason the partner will see. Only a KYC waiting for review. */
  async review(kycId: string, dto: ReviewPartnerKycDto, adminId: string) {
    const reason = dto.reason?.trim() || null;
    if (dto.status === KycStatus.REJECTED && !reason)
      throw new BadRequestException(
        'Write why it is rejected, so the partner can fix it',
      );
    const updated = await this.prisma.partnerKyc.updateMany({
      where: { id: kycId, status: KycStatus.PENDING },
      data: {
        status: dto.status,
        rejectReason: dto.status === KycStatus.REJECTED ? reason : null,
        reviewedAt: new Date(),
        reviewedById: adminId,
      },
    });
    if (updated.count === 0)
      throw new ConflictException(
        'This verification is not waiting for review',
      );
    return this.prisma.partnerKyc.findUniqueOrThrow({
      where: { id: kycId },
      select: KYC_SELECT,
    });
  }
}
