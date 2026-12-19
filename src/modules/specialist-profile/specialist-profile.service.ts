import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, UserRole, UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { LocationsService } from '../locations/locations.service';
import { phoneLookupVariants } from '../../common/phone';
import {
  AdminCreateSpecialistDto,
  PartnerAddSpecialistDto,
  UpdateMySpecialistLocationDto,
} from './dto/specialist-profile.dto';

const SPECIALIST_USER_SELECT = {
  id: true,
  name: true,
  mobileNumber: true,
  role: true,
  status: true,
} as const;

/**
 * An ADMIN creates specialists for any partner and moves them between partners (AGENTS.md §10,
 * auth/role-policy.ts). A PARTNER may add specialists to their OWN team only (listMyTeam / addToMyTeam);
 * they can never take a specialist from another partner. The controller enforces the roles.
 */
@Injectable()
export class SpecialistProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly locations: LocationsService,
  ) {}

  async createByAdmin(data: AdminCreateSpecialistDto) {
    await this.assertPartnerAgency(data.partnerAgencyId);
    const where = this.homeArea(data);

    const existingUser = await this.prisma.user.findUnique({
      where: { mobileNumber: data.mobileNumber },
      include: { specialistProfile: { select: { id: true } } },
    });

    if (existingUser && existingUser.role !== UserRole.SPECIALIST) {
      throw new ConflictException(
        `This phone number is already registered as ${existingUser.role}. A number can only have one role.`,
      );
    }
    if (existingUser?.specialistProfile) {
      throw new ConflictException('This phone number is already a specialist');
    }

    return this.prisma.$transaction(async (tx) => {
      const user =
        existingUser ??
        (await tx.user.create({
          data: {
            mobileNumber: data.mobileNumber,
            name: data.name,
            role: UserRole.SPECIALIST,
            // Created by an admin, so there is no sign-up/OTP step to wait for.
            status: 'ACTIVE',
            isVerified: true,
            ...where,
          },
        }));

      // An account that already existed (a specialist with no profile yet) gets the area the form was filled with.
      if (existingUser && where)
        await tx.user.update({ where: { id: user.id }, data: where });

      // Workshop / home address: their default one.
      const address = data.address?.trim();
      if (address)
        await tx.userAddress.create({
          data: { userId: user.id, addressText: address, isDefault: true },
        });

      // Expertise: the sub-services they work in, kept in the same table as a partner's skills.
      if (data.serviceIds?.length) {
        const services = await tx.service.findMany({
          where: {
            id: { in: data.serviceIds },
            isActive: true,
            isDeleted: false,
            isCustom: false,
          },
          select: { id: true },
        });
        for (const service of services)
          await tx.serviceAssignee.upsert({
            where: {
              userId_serviceId: { userId: user.id, serviceId: service.id },
            },
            update: { isActive: true },
            create: { userId: user.id, serviceId: service.id },
          });
      }

      return tx.specialistProfile.create({
        data: {
          userId: user.id,
          partnerAgencyId: data.partnerAgencyId,
          invitedAt: new Date(),
        },
        include: {
          user: { select: SPECIALIST_USER_SELECT },
          partnerAgency: true,
        },
      });
    });
  }

  /**
   * Where the specialist lives: the district and the upazila always travel together and must match, as everywhere
   * else. Nothing sent (the partner's own team form) leaves their area as it is.
   */
  private homeArea(data: AdminCreateSpecialistDto) {
    const hasDistrict = data.districtId !== undefined;
    const hasUpazila = data.upazilaId !== undefined;
    if (hasDistrict !== hasUpazila)
      throw new BadRequestException(
        'Send the district and the upazila together',
      );
    if (!hasDistrict) return undefined;
    if (!this.locations.isValidLocation(data.districtId!, data.upazilaId!))
      throw new BadRequestException(
        'The upazila does not belong to the district',
      );
    return { districtId: data.districtId!, upazilaId: data.upazilaId! };
  }

  /** The signed-in partner's own specialists (their team), with how many jobs each has running. */
  async listMyTeam(partnerUserId: string) {
    const partner = await this.loadPartner(partnerUserId);
    const specialists = await this.prisma.specialistProfile.findMany({
      where: { partnerAgencyId: partner.id },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        createdAt: true,
        user: {
          select: {
            name: true,
            username: true,
            profilePhoto: true,
            mobileNumber: true,
            status: true,
          },
        },
        _count: {
          select: {
            orders: {
              where: {
                orderStatus: {
                  in: [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS],
                },
              },
            },
          },
        },
      },
    });

    return specialists.map(({ user, _count, ...specialist }) => ({
      ...specialist,
      name: user.name,
      username: user.username,
      profilePhoto: user.profilePhoto,
      // The partner typed this number in when adding the specialist, so it is shown back to them.
      mobileNumber: user.mobileNumber,
      isActive: user.status === UserStatus.ACTIVE,
      activeJobs: _count.orders,
    }));
  }

  /**
   * A partner adds a specialist to their own team. A new number becomes a specialist account under this
   * partner; a specialist with no partner yet joins this one. A number that already has another role, or a
   * specialist who already works for another partner, is refused (only an admin moves specialists).
   */
  async addToMyTeam(partnerUserId: string, data: PartnerAddSpecialistDto) {
    const partner = await this.loadPartner(partnerUserId);
    // A company employee ("Permanent") works alone (owner, 2026-12-09).
    if (partner.isCompanyEmployee)
      throw new ForbiddenException(
        'A permanent (company) partner cannot have specialists',
      );
    const name = data.name.trim();

    const existingUser = await this.prisma.user.findFirst({
      where: { mobileNumber: { in: phoneLookupVariants(data.mobileNumber) } },
      select: {
        id: true,
        role: true,
        specialistProfile: { select: { id: true, partnerAgencyId: true } },
      },
    });

    if (existingUser && existingUser.role !== UserRole.SPECIALIST) {
      throw new ConflictException(
        `This phone number is already registered as ${existingUser.role.toLowerCase()}. A number can only have one role.`,
      );
    }

    const specialistProfile = existingUser?.specialistProfile;
    if (specialistProfile?.partnerAgencyId === partner.id) {
      throw new ConflictException('This specialist is already in your team');
    }
    if (specialistProfile?.partnerAgencyId) {
      throw new ConflictException(
        'This specialist already works for another partner. Ask support to move them.',
      );
    }

    const created = await this.prisma.$transaction(async (tx) => {
      if (specialistProfile) {
        return tx.specialistProfile.update({
          where: { id: specialistProfile.id },
          data: { partnerAgencyId: partner.id, invitedAt: new Date() },
        });
      }

      const user =
        existingUser ??
        (await tx.user.create({
          data: {
            mobileNumber: data.mobileNumber,
            name,
            role: UserRole.SPECIALIST,
            // Added by their partner, so there is no sign-up/OTP step to wait for.
            status: 'ACTIVE',
            isVerified: true,
          },
        }));

      return tx.specialistProfile.create({
        data: {
          userId: user.id,
          partnerAgencyId: partner.id,
          invitedAt: new Date(),
        },
      });
    });

    return { id: created.id, name, mobileNumber: data.mobileNumber };
  }

  /**
   * A partner removes a specialist from their own team (owner, 2026-12-09). The specialist's account stays; they
   * only stop working under this partner (no partner, as after an admin detaches them). Refused while they have a
   * job running, so no order is left with a specialist from outside the team. Their finished jobs keep their name.
   */
  async removeFromMyTeam(partnerUserId: string, specialistProfileId: string) {
    const partner = await this.loadPartner(partnerUserId);
    const specialist = await this.prisma.specialistProfile.findUnique({
      where: { id: specialistProfileId },
      select: { id: true, partnerAgencyId: true },
    });
    if (!specialist || specialist.partnerAgencyId !== partner.id)
      throw new NotFoundException('This specialist is not in your team');

    const activeJobs = await this.prisma.order.count({
      where: {
        specialistId: specialist.id,
        orderStatus: { in: [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS] },
      },
    });
    if (activeJobs > 0) {
      throw new ConflictException(
        `This specialist has ${activeJobs} running job(s). Assign those jobs to someone else or finish them first.`,
      );
    }

    await this.prisma.specialistProfile.update({
      where: { id: specialist.id },
      data: { partnerAgencyId: null },
    });
    return { id: specialist.id, removed: true };
  }

  private async loadPartner(partnerUserId: string) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId: partnerUserId },
      select: { id: true, isCompanyEmployee: true },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');
    return partner;
  }

  /** Every specialist with the partner agency they work under (admin screen). */
  listForAdmin() {
    return this.prisma.specialistProfile.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            mobileNumber: true,
            status: true,
          },
        },
        partnerAgency: {
          select: {
            id: true,
            companyName: true,
            user: { select: { name: true, username: true } },
          },
        },
      },
    });
  }

  async assignAgency(profileId: string, partnerAgencyId: string | null) {
    const current = await this.prisma.specialistProfile.findUnique({
      where: { id: profileId },
      select: { id: true, partnerAgencyId: true },
    });
    if (!current) throw new NotFoundException('Specialist profile not found');
    if (partnerAgencyId) await this.assertPartnerAgency(partnerAgencyId);

    // Moving a specialist in the middle of a job would leave that job with a specialist from another partner.
    if (current.partnerAgencyId !== partnerAgencyId) {
      const activeJobs = await this.prisma.order.count({
        where: {
          specialistId: profileId,
          orderStatus: { in: [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS] },
        },
      });
      if (activeJobs > 0) {
        throw new ConflictException(
          `This specialist has ${activeJobs} active job(s). Move them after the jobs are finished.`,
        );
      }
    }

    return this.prisma.specialistProfile.update({
      where: { id: profileId },
      data: { partnerAgencyId },
      include: {
        user: { select: SPECIALIST_USER_SELECT },
        partnerAgency: true,
      },
    });
  }

  async removeByAdmin(profileId: string) {
    await this.assertExists(profileId);
    await this.prisma.specialistProfile.delete({ where: { id: profileId } });
    return { message: 'Specialist profile deleted successfully' };
  }

  findMine(userId: string) {
    return this.prisma.specialistProfile.findUnique({
      where: { userId },
      include: { partnerAgency: true },
    });
  }

  async findOne(id: string) {
    const profile = await this.prisma.specialistProfile.findUnique({
      where: { id },
      include: {
        user: { select: SPECIALIST_USER_SELECT },
        partnerAgency: true,
      },
    });

    if (!profile) throw new NotFoundException('Specialist profile not found');
    return profile;
  }

  /** A specialist reports where they are. Their agency can't be changed from here. */
  async updateMyLocation(userId: string, data: UpdateMySpecialistLocationDto) {
    const existing = await this.prisma.specialistProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Specialist profile not found');

    return this.prisma.specialistProfile.update({
      where: { userId },
      data: { currentLat: data.currentLat, currentLong: data.currentLong },
      include: { partnerAgency: true },
    });
  }

  private async assertExists(profileId: string) {
    const existing = await this.prisma.specialistProfile.findUnique({
      where: { id: profileId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Specialist profile not found');
  }

  private async assertPartnerAgency(partnerAgencyId?: string) {
    if (!partnerAgencyId) return;

    const partner = await this.prisma.partnerProfile.findUnique({
      where: { id: partnerAgencyId },
      select: {
        id: true,
        isCompanyEmployee: true,
        user: { select: { role: true } },
      },
    });

    if (!partner || partner.user.role !== UserRole.PARTNER)
      throw new BadRequestException('Partner agency not found');
    // A company employee ("Permanent") works alone (owner, 2026-12-09).
    if (partner.isCompanyEmployee)
      throw new BadRequestException(
        'A permanent (company) partner cannot have specialists',
      );
  }
}
