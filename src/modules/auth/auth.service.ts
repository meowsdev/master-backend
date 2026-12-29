import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RequestOtpDto } from './dto/request-otp.dto';
import { OtpService } from './otp.service';
import { getOtpConfig } from './otp.config';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { CompleteProfileDto } from './dto/complete-profile.dto';
import { SpecialistLoginDto } from './dto/specialist-login.dto';
import {
  OrderStatus,
  Prisma,
  RevisionStatus,
  UserRole,
  UserStatus,
} from '@prisma/client';
import { SessionContext, SessionsService } from './sessions.service';
import { LocationsService } from '../locations/locations.service';
import { SELF_SERVICE_SIGNUP_ROLES } from './role-policy';
import { phoneLookupVariants } from '../../common/phone';
import { kycAllowsOrders } from '../partner-kyc/kyc-rules';
import { SmsService } from '../sms/sms.service';
import { getSmsConfig } from '../sms/sms.config';
import { otpSms } from '../sms/sms-templates';

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

const USER_SELECT = {
  id: true,
  mobileNumber: true,
  email: true,
  name: true,
  username: true,
  districtId: true,
  upazilaId: true,
  profilePhoto: true,
  role: true,
  status: true,
  isVerified: true,
  // Paid verification: with isVerified it makes the tick beside their own name blue.
  isPayVerified: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** A specialist's jobs still running: accepted / in progress, or completed with a revision open. */
const specialistRunningJobsWhere = (
  specialistId: string,
): Prisma.OrderWhereInput => ({
  specialistId,
  OR: [
    { orderStatus: { in: [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS] } },
    {
      orderStatus: OrderStatus.COMPLETED,
      revisions: {
        some: {
          revisionStatus: {
            in: [RevisionStatus.REQUESTED, RevisionStatus.ACCEPTED],
          },
        },
      },
    },
  ],
});

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly otp: OtpService,
    private readonly locations: LocationsService,
    // Optional only so unit tests that build AuthService by hand keep working; the module always provides it.
    @Optional() private readonly sms?: SmsService,
  ) {}

  async requestOtp(data: RequestOtpDto, ip?: string) {
    const sent = await this.otp.send(data.phoneNumber, ip);

    // The SMS goes out in the background: the reply (and its shape) does not wait for or depend on the gateway.
    // SmsService never throws; with SMS off (SMS_ENABLED) it only logs a SKIPPED row. Failures keep the normal resend
    // wait (owner's choice); the fallback account covers a dead balance or key. See docs/sms-gateway.md.
    void this.sms?.send({
      purpose: 'OTP',
      to: data.phoneNumber,
      text: otpSms(getSmsConfig().brandName, sent.code, sent.expiresInSeconds),
      secrets: [sent.code],
    });

    // Same response whether or not an account exists for this number.
    const { logCodeToConsole } = getOtpConfig();
    if (logCodeToConsole) {
      this.logger.warn(
        `[DEV ONLY] OTP for ${data.phoneNumber}: ${sent.code} (valid ${sent.expiresInSeconds}s)`,
      );
    }

    return {
      message: 'OTP sent successfully',
      phoneNumber: data.phoneNumber,
      expiresInSeconds: sent.expiresInSeconds,
      retryAfterSeconds: sent.retryAfterSeconds,
      nextAllowedAt: sent.nextAllowedAt,
    };
  }

  async verifyOtp(data: VerifyOtpDto, ctx: SessionContext = {}) {
    await this.otp.verify(data.phoneNumber, data.code);

    // An existing account is found however its number was written (+880..., 880..., 01...). Otherwise a second,
    // empty client account would be made next to the real one, and the person would land in the wrong role.
    const existingId = await this.findUserIdByPhone(data.phoneNumber);
    // Signing in must never lift a block or a ban: only staff can (admin-members moderation).
    if (existingId) await this.assertNotBlocked(existingId);
    const user = existingId
      ? await this.prisma.user.update({
          where: { id: existingId },
          data: { isVerified: true, status: 'ACTIVE' },
          select: USER_SELECT,
        })
      : await this.prisma.user.create({
          data: {
            mobileNumber: data.phoneNumber,
            isVerified: true,
            status: 'ACTIVE',
          },
          select: USER_SELECT,
        });

    // Profile fields are optional, so a client who only verified a number still needs the
    // profile row that orders hang off.
    if (user.role === UserRole.CLIENT) {
      await this.prisma.clientProfile.upsert({
        where: { userId: user.id },
        update: {},
        create: { userId: user.id },
      });
    }

    const tokens = await this.sessions.createSession(user, ctx);
    return {
      user,
      tokens,
    };
  }

  /** A blocked (SUSPENDED) or BANNED account cannot sign in; INACTIVE accounts are reactivated by signing in. */
  private async assertNotBlocked(userId: string) {
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true },
    });
    if (account?.status === 'BANNED')
      throw new ForbiddenException(
        'This account is banned. Please contact support.',
      );
    if (account?.status === 'SUSPENDED')
      throw new ForbiddenException(
        'This account is blocked. Please contact support.',
      );
  }

  /** The account for a phone number, matching the exact stored form first and the other known forms after it. */
  private async findUserIdByPhone(phone: string): Promise<string | null> {
    const matches = await this.prisma.user.findMany({
      where: { mobileNumber: { in: phoneLookupVariants(phone) } },
      select: { id: true, mobileNumber: true },
    });
    return (
      (matches.find((match) => match.mobileNumber === phone) ?? matches[0])
        ?.id ?? null
    );
  }

  async specialistLogin(data: SpecialistLoginDto, ctx: SessionContext = {}) {
    // Owner decision (2026-12-05): nobody signs in without an OTP sent to their phone. This shared-password login is
    // off unless SPECIALIST_PASSWORD_LOGIN_ENABLED=true, and even then only with SPECIALIST_DEFAULT_PASSWORD set.
    const validPassword = process.env.SPECIALIST_DEFAULT_PASSWORD;
    if (
      process.env.SPECIALIST_PASSWORD_LOGIN_ENABLED !== 'true' ||
      !validPassword
    ) {
      throw new ForbiddenException(
        'Password login is turned off. Please sign in with the OTP sent to your phone.',
      );
    }

    if (data.password !== validPassword) {
      throw new UnauthorizedException('Invalid phone number or password');
    }

    const existingId = await this.findUserIdByPhone(data.phoneNumber);
    let user = existingId
      ? await this.prisma.user.findUnique({
          where: { id: existingId },
          include: { specialistProfile: true },
        })
      : null;

    if (!user) {
      throw new UnauthorizedException(
        'Specialist account not found with this phone number',
      );
    }

    // A specialist who switched to their client side still signs in here (they switch back with Switch Account).
    const isSpecialist =
      user.role === UserRole.SPECIALIST ||
      Boolean(user.specialistProfile?.partnerAgencyId);
    if (!isSpecialist) {
      throw new UnauthorizedException(
        `This phone number is registered as ${user.role}. Each phone number can only have one role and cannot be used as a specialist.`,
      );
    }
    // Signing in must never lift a block or a ban.
    await this.assertNotBlocked(user.id);

    await this.prisma.specialistProfile.upsert({
      where: { userId: user.id },
      update: {
        lastLoginAt: new Date(),
      },
      create: {
        userId: user.id,
        lastLoginAt: new Date(),
      },
    });

    if (user.status !== 'ACTIVE' || !user.isVerified) {
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: {
          status: 'ACTIVE',
          isVerified: true,
        },
        include: {
          specialistProfile: true,
        },
      });
    }

    const tokens = await this.sessions.createSession(user, ctx);

    return {
      user: {
        id: user.id,
        mobileNumber: user.mobileNumber,
        email: user.email,
        name: user.name,
        profilePhoto: user.profilePhoto,
        role: user.role,
        status: user.status,
        isVerified: user.isVerified,
        isPayVerified: user.isPayVerified,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
      // Specialist login keeps the legacy body-token response.
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  async completeProfile(userid: string, data: CompleteProfileDto) {
    const user = await this.prisma.user.findUnique({
      where: {
        id: userid,
      },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }

    if (data.email && data.email !== user.email) {
      const isEmailExisit = await this.prisma.user.findUnique({
        where: {
          email: data.email,
        },
      });

      if (isEmailExisit) {
        throw new BadRequestException('Email already exists');
      }
    }

    // ADMIN, MANAGER, SUPPORT and SPECIALIST accounts are created by an administrator;
    // nobody may pick them for themselves while signing up.
    if (
      !user.name &&
      data.role &&
      !SELF_SERVICE_SIGNUP_ROLES.includes(data.role)
    ) {
      throw new ForbiddenException(
        `The ${data.role} role can only be granted by an administrator`,
      );
    }

    // Strict single role constraint: A phone number cannot have more than one role
    if (user.name && data.role && data.role !== user.role) {
      throw new BadRequestException(
        `A single phone number cannot have more than one role. This phone number is already registered as ${user.role}.`,
      );
    }

    // A brand-new account (no name yet) needs a name and a username.
    // The location is optional.
    if (!user.name) {
      const missing = (
        [
          ['fullName', data.fullName],
          ['username', data.username],
        ] as const
      )
        .filter(([, value]) => value === undefined || value === '')
        .map(([field]) => field);
      if (missing.length > 0) {
        throw new BadRequestException(
          `Missing required fields: ${missing.join(', ')}`,
        );
      }
    }

    if (data.username !== undefined) {
      const isTaken = await this.isUsernameTaken(data.username, userid);
      if (isTaken) throw new BadRequestException('Username already taken');
    }

    // Location is optional, but district and upazila go together: both set
    // (and a real pair), or both null to clear it.
    const isClearingLocation =
      data.districtId === null && data.upazilaId === null;
    if (!isClearingLocation) {
      const hasDistrict = data.districtId != null;
      const hasUpazila = data.upazilaId != null;
      if (hasDistrict !== hasUpazila) {
        throw new BadRequestException('Send districtId and upazilaId together');
      }
      if (
        hasDistrict &&
        !this.locations.isValidLocation(data.districtId!, data.upazilaId!)
      ) {
        throw new BadRequestException(
          'Upazila does not belong to the district',
        );
      }
    }

    // A role is picked only once, by a brand-new sign-up: an account with no name yet that is still the plain CLIENT
    // the OTP login made. A role an admin or the seed gave (ADMIN, PARTNER, SPECIALIST, staff) is never replaced by
    // the profile form, which always sends CLIENT for a first visit (owner's rule, 2026-12-06).
    const canPickRole = !user.name && user.role === UserRole.CLIENT;
    const role = canPickRole ? data.role || user.role : user.role;

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: {
          id: userid,
        },
        data: {
          name: data.fullName !== undefined ? data.fullName : user.name,
          username: data.username !== undefined ? data.username : user.username,
          districtId:
            data.districtId !== undefined ? data.districtId : user.districtId,
          upazilaId:
            data.upazilaId !== undefined ? data.upazilaId : user.upazilaId,
          email: data.email !== undefined ? data.email : user.email,
          profilePhoto:
            data.profilePhoto !== undefined
              ? data.profilePhoto
              : user.profilePhoto,
          role,
        },
      });
      await this.ensureProfile(tx, userid, role);
    });

    return this.getMe(userid);
  }

  /** Public check behind the sign-up form's username tick. */
  async checkUsername(username: string) {
    const normalized = (username ?? '').trim();
    if (!USERNAME_PATTERN.test(normalized)) {
      return { available: false, reason: 'INVALID' as const };
    }
    const isTaken = await this.isUsernameTaken(normalized);
    return isTaken
      ? { available: false, reason: 'TAKEN' as const }
      : { available: true as const };
  }

  private async isUsernameTaken(username: string, exceptUserId?: string) {
    const existing = await this.prisma.user.findUnique({
      where: { username },
      select: { id: true },
    });
    return Boolean(existing && existing.id !== exceptUserId);
  }

  async switchProfile(userId: string, role: UserRole) {
    const validRoles: UserRole[] = Object.values(UserRole);

    if (!validRoles.includes(role)) {
      throw new BadRequestException('Invalid role specified');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        partnerProfile: {
          select: {
            kycGraceUntil: true,
            isAutoVerified: true,
            partnerStatus: true,
            kyc: { select: { status: true } },
          },
        },
        specialistProfile: { select: { id: true, partnerAgencyId: true } },
      },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }
    if (user.role === role) return this.getMe(userId);

    /*
     * One number, several sides, switched with Switch Account. The active side is User.role, which every request
     * reads fresh, so the whole app follows at once.
     * - client ⇄ partner: partner once their KYC is approved (as before);
     * - specialist → client, specialist → partner (KYC approved, like a client), and back to specialist while
     *   they still have a specialist side (they are in a partner's team). Becoming a partner ends the specialist
     *   side: they leave their partner's team (the owner's rule);
     * - a specialist may go to their client side any time, even with running jobs: they come back with Switch
     *   Account (the owner's rule). Becoming a partner waits until their running jobs are done, because it ends the
     *   specialist side and the jobs would be left without them.
     * Every other change of role (staff, counselor) stays impossible, as before.
     */
    const hasSpecialistSide = this.hasSpecialistSide(user);
    const canSwitch =
      (role === UserRole.CLIENT &&
        (user.role === UserRole.PARTNER ||
          user.role === UserRole.SPECIALIST)) ||
      (role === UserRole.PARTNER &&
        (user.role === UserRole.CLIENT || user.role === UserRole.SPECIALIST)) ||
      (role === UserRole.SPECIALIST &&
        (user.role === UserRole.CLIENT || user.role === UserRole.PARTNER) &&
        hasSpecialistSide);
    if (!canSwitch) {
      throw new BadRequestException(
        `This account is registered as ${user.role} and cannot switch to ${role}.`,
      );
    }
    // Staff blocked / banned the partner side (owner, 2026-12-09): the client side stays, the partner side does not open.
    if (
      role === UserRole.PARTNER &&
      (user.partnerProfile?.partnerStatus === UserStatus.BANNED ||
        user.partnerProfile?.partnerStatus === UserStatus.SUSPENDED)
    ) {
      throw new ForbiddenException(
        user.partnerProfile.partnerStatus === UserStatus.BANNED
          ? 'Your partner account is banned. You can keep using the app as a client.'
          : 'Your partner account is blocked for now. You can keep using the app as a client.',
      );
    }
    if (
      role === UserRole.PARTNER &&
      !(user.partnerProfile && kycAllowsOrders(user.partnerProfile))
    ) {
      throw new ForbiddenException(
        'Your partner verification (KYC) must be approved before you can switch to partner.',
      );
    }
    if (
      role === UserRole.PARTNER &&
      user.role === UserRole.SPECIALIST &&
      user.specialistProfile
    ) {
      const runningJobs = await this.prisma.order.count({
        where: specialistRunningJobsWhere(user.specialistProfile.id),
      });
      if (runningJobs > 0) {
        throw new ConflictException(
          `You have ${runningJobs} running job(s). Finish them first, then become a partner.`,
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      // A partner switching to client for the first time gets their client side now.
      await this.ensureProfile(tx, userId, role);
      // A specialist who becomes a partner leaves their partner's team: no specialist side any more.
      if (
        role === UserRole.PARTNER &&
        user.specialistProfile?.partnerAgencyId
      ) {
        await tx.specialistProfile.update({
          where: { id: user.specialistProfile.id },
          data: { partnerAgencyId: null },
        });
      }
      await tx.user.update({ where: { id: userId }, data: { role } });
    });
    return this.getMe(userId);
  }

  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: {
        id: userId,
      },
      select: {
        ...USER_SELECT,
        // The default saved address fills the Place Order form, so the client does not type it every time.
        addresses: {
          where: { isDefault: true },
          take: 1,
          select: { id: true, addressText: true, isDefault: true },
        },
        clientProfile: {
          select: {
            id: true,
            gender: true,
            dateOfBirth: true,
            // Average of the ratings partners gave this client; shown in the client's own header.
            rating: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        partnerProfile: {
          select: {
            id: true,
            bio: true,
            experienceYears: true,
            isAvailable: true,
            rating: true,
            totalCompletedOrders: true,
            level: true,
            monthlyEarnings: true,
            walletBalance: true,
            isBlockedForNegative: true,
            // Their own "Permanent" tag (company employee, owner 2026-12-09).
            isCompanyEmployee: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        counselorProfile: {
          select: {
            id: true,
            activeChatCount: true,
            isOnline: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        specialistProfile: {
          select: {
            id: true,
            partnerAgencyId: true,
            lastLoginAt: true,
            invitedAt: true,
            currentLat: true,
            currentLong: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });

    if (!user) return null;

    // The sides this number can switch to: a partner can always be a client too; a client can be a partner once
    // their KYC is approved (or they were a partner before KYC and are in their grace period). Others: one role.
    const availableRoles: UserRole[] = [user.role];
    const isSwitchable =
      user.role === UserRole.PARTNER ||
      user.role === UserRole.CLIENT ||
      user.role === UserRole.SPECIALIST;
    if (isSwitchable) {
      const specialistSide = await this.prisma.specialistProfile.findUnique({
        where: { userId },
        select: { id: true, partnerAgencyId: true },
      });
      if (user.role !== UserRole.CLIENT) availableRoles.push(UserRole.CLIENT);
      if (
        user.role !== UserRole.PARTNER &&
        (await this.canActAsPartner(userId))
      )
        availableRoles.push(UserRole.PARTNER);
      if (
        user.role !== UserRole.SPECIALIST &&
        this.hasSpecialistSide({ specialistProfile: specialistSide })
      )
        availableRoles.push(UserRole.SPECIALIST);
    }

    return {
      ...user,
      ...(await this.lastOrderPlaceFallback(user)),
      availableRoles,
      activeProfile: this.getActiveProfile(user),
    };
  }

  /**
   * A client whose orders predate the saved address (or whose save failed) has no default address yet.
   * Their latest order's place fills the Place Order form instead, so they never type it twice.
   */
  private async lastOrderPlaceFallback(user: {
    role: UserRole;
    districtId: number | null;
    upazilaId: number | null;
    addresses: Array<{ id: string; addressText: string; isDefault: boolean }>;
    clientProfile: { id: string } | null;
  }) {
    const hasArea = Boolean(user.districtId && user.upazilaId);
    if (
      user.role !== UserRole.CLIENT ||
      !user.clientProfile ||
      (user.addresses.length > 0 && hasArea)
    ) {
      return {};
    }

    const last = await this.prisma.orderBookingDetail.findFirst({
      where: { order: { clientId: user.clientProfile.id } },
      orderBy: { createdAt: 'desc' },
      select: {
        orderId: true,
        addressDetail: true,
        districtId: true,
        upazilaId: true,
      },
    });
    if (!last) return {};

    return {
      ...(hasArea
        ? {}
        : { districtId: last.districtId, upazilaId: last.upazilaId }),
      ...(user.addresses.length > 0
        ? {}
        : {
            addresses: [
              {
                id: last.orderId,
                addressText: last.addressDetail,
                isDefault: true,
              },
            ],
          }),
    };
  }

  private getActiveProfile(user: {
    role: UserRole;
    clientProfile: unknown;
    partnerProfile: unknown;
    counselorProfile: unknown;
    specialistProfile?: unknown;
  }) {
    if (user.role === UserRole.CLIENT) return user.clientProfile;
    if (user.role === UserRole.PARTNER) return user.partnerProfile;
    if (user.role === UserRole.COUNSELOR) return user.counselorProfile;
    if (user.role === UserRole.SPECIALIST) return user.specialistProfile;
    return null;
  }

  /** Still a specialist: on the specialist side now, or in a partner's team to go back to. */
  /**
   * The specialist side is the SpecialistProfile row itself, and nothing else (owner, 2026-12-29).
   *
   * It used to also demand that they were in a partner's team, or already sitting on the specialist side. That
   * locked a specialist out for good: one who was in no team (`partnerAgencyId` null) switched to their client
   * side, `User.role` became CLIENT, and from then on both halves of the test were false -- the profile row was
   * still there, just invisible, with no way back. Anyone caught by that comes back as soon as this ships; the
   * rows were never deleted.
   */
  private hasSpecialistSide(user: {
    specialistProfile: { partnerAgencyId: string | null } | null;
  }) {
    return user.specialistProfile !== null;
  }

  private async canActAsPartner(userId: string): Promise<boolean> {
    const profile = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: {
        kycGraceUntil: true,
        isAutoVerified: true,
        partnerStatus: true,
        kyc: { select: { status: true } },
      },
    });
    return Boolean(profile && kycAllowsOrders(profile));
  }

  private async ensureProfile(
    tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
    userId: string,
    role: UserRole,
  ) {
    if (role === UserRole.CLIENT) {
      await tx.clientProfile.upsert({
        where: { userId },
        update: {},
        create: { userId },
      });
    }

    if (role === UserRole.PARTNER) {
      await tx.partnerProfile.upsert({
        where: { userId },
        update: {},
        create: { userId },
      });
    }

    if (role === UserRole.COUNSELOR) {
      await tx.counselorProfile.upsert({
        where: { userId },
        update: {},
        create: { userId },
      });
    }

    if (role === UserRole.SPECIALIST) {
      await tx.specialistProfile.upsert({
        where: { userId },
        update: {},
        create: { userId },
      });
    }
  }

  async rechargePartnerWallet(userId: string, amount: number) {
    if (amount <= 0) {
      throw new BadRequestException(
        'Recharge amount must be greater than zero',
      );
    }

    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId },
    });

    if (!partner) {
      throw new NotFoundException('Partner profile not found');
    }

    const currentBalance = Number(partner.walletBalance);
    const newBalance = currentBalance + amount;
    const isBlockedForNegative = newBalance < 0;

    await this.prisma.partnerProfile.update({
      where: { id: partner.id },
      data: {
        walletBalance: newBalance,
        isBlockedForNegative,
        // Same rule as paying the due: a cleared wallet makes the partner available again.
        isAvailable: !isBlockedForNegative,
      },
    });

    return this.getMe(userId);
  }
}
