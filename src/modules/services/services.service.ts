import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import slugify from 'slugify';
import { CreateCategoryDto, UpdateCategoryDto } from './dto/category.dto';
import { CreateServiceDto, UpdateServiceDto } from './dto/service.dto';
import { DiscoverPartnersQueryDto } from './dto/discover-partners.dto';
import { CatalogLevel } from '@prisma/client';

@Injectable()
export class ServicesService {
  constructor(private readonly prisma: PrismaService) {}

  async createCategory(data: CreateCategoryDto) {
    // A Bengali-only name slugifies to nothing, so a short unique id stands in.
    const slug =
      data.slug ||
      slugify(data.name, { lower: true, strict: true }) ||
      `category-${Date.now().toString(36)}`;

    const existingCategory = await this.prisma.serviceCategory.findFirst({
      where: {
        OR: [
          {
            name: data.name,
          },
          {
            slug: slug,
          },
        ],
      },
    });

    if (existingCategory) {
      throw new BadRequestException('Category already exists');
    }

    // The chip (a TOP_CATEGORY row) the admin had open decides the tab (docs/digital-service.md), so a category
    // made on the Digital tab is digital without anyone picking it. No chip: whatever was sent, else HOME as before.
    const group = data.groupId
      ? await this.prisma.serviceCategory.findFirst({
          where: { id: data.groupId, level: CatalogLevel.TOP_CATEGORY },
          select: { kind: true },
        })
      : null;

    return this.prisma.serviceCategory.create({
      data: {
        ...data,
        level: CatalogLevel.MAIN_SERVICE,
        slug,
        ...(group ? { kind: group.kind } : {}),
      },
    });
  }

  async getAllCategory() {
    return this.prisma.serviceCategory.findMany({
      where: {
        level: CatalogLevel.MAIN_SERVICE,
        isActive: true,
        isDeleted: false,
      },
      include: {
        services: {
          where: { isActive: true, isDeleted: false, isCustom: false },
        },
        _count: { select: { services: true } },
      },
    });
  }

  async getSingleCategory(identifier: string) {
    const category = await this.prisma.serviceCategory.findFirst({
      where: {
        level: CatalogLevel.MAIN_SERVICE,
        OR: [{ id: identifier }, { slug: identifier }],
        isDeleted: false,
        isActive: true,
      },
      include: {
        services: {
          where: { isActive: true, isDeleted: false, isCustom: false },
        },
      },
    });

    if (!category) {
      throw new NotFoundException('Category not found');
    }

    return category;
  }

  async updateSingleCategory(id: string, data: UpdateCategoryDto) {
    // A top-bar chip is edited on its own screen (catalog-admin), never through here: without this, its id would
    // now reach this update, because both levels live in one table.
    await this.mustBeMainService(id);
    try {
      return await this.prisma.serviceCategory.update({
        where: {
          id,
        },
        data,
      });
    } catch (error) {
      // Main service names are unique: say so instead of failing with a server error.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Another main service already has this name',
        );
      }
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        throw new NotFoundException('Main service not found');
      }
      throw error;
    }
  }

  async deleteSingleCategory(id: string) {
    await this.mustBeMainService(id);
    return this.prisma.serviceCategory.update({
      where: {
        id,
      },
      data: {
        isDeleted: true,
      },
    });
  }

  /** Refuses an id that is not a main service, the way a missing row did when the two levels were two tables. */
  private async mustBeMainService(id: string) {
    const found = await this.prisma.serviceCategory.findFirst({
      where: { id, level: CatalogLevel.MAIN_SERVICE },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Main service not found');
  }

  async createService(data: CreateServiceDto) {
    // The live database requires a slug, unique inside the main service.
    const slug =
      slugify(data.name, { lower: true, strict: true }) ||
      `service-${Date.now().toString(36)}`;
    // Every sub-service starts with one priced option, so clients can add it to the cart right away;
    // admins add more options (sizes, tons) in the catalog editor.
    return this.prisma.service.create({
      data: {
        ...data,
        slug,
        variants: {
          create: {
            name: 'Standard',
            price: data.basePrice,
            priceUnit: data.priceUnit,
            durationMin: data.durationMin,
          },
        },
      },
    });
  }

  async getAllServices(
    categoryId?: string,
    search?: string,
    isPopular?: boolean,
  ) {
    const services = await this.prisma.service.findMany({
      where: {
        isActive: true,
        isDeleted: false,
        isCustom: false,
        ...(categoryId ? { categoryId } : {}),
        ...(isPopular !== undefined ? { isPopular } : {}),
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { nameBn: { contains: search, mode: 'insensitive' } },
                { description: { contains: search, mode: 'insensitive' } },
                {
                  category: { name: { contains: search, mode: 'insensitive' } },
                },
                {
                  category: {
                    nameBn: { contains: search, mode: 'insensitive' },
                  },
                },
              ],
            }
          : {}),
      },
      include: {
        category: true,
        // Only partners who can actually take orders for this service today
        serviceAssignments: {
          where: {
            isActive: true,
            user: {
              status: 'ACTIVE',
              partnerProfile: { is: { isBlockedForNegative: false } },
            },
          },
          select: {
            user: {
              select: {
                name: true,
                partnerProfile: { select: { rating: true } },
              },
            },
          },
        },
      },
      orderBy: [
        { isPopular: 'desc' },
        { orderCount: 'desc' },
        { createdAt: 'asc' },
      ],
    });

    return services.map(({ serviceAssignments, ...service }) =>
      this.attachPartnerSummary(service, serviceAssignments),
    );
  }

  /**
   * Builds the lightweight partner preview shown in the client chat list:
   * best-rated partner names first, plus the average of rated partners.
   * Unrated partners are left out of the average so a new service reads "New".
   */
  private attachPartnerSummary<T extends object>(
    service: T,
    assignments: Array<{
      user: {
        name: string | null;
        partnerProfile: { rating: unknown } | null;
      };
    }>,
  ) {
    const partners = assignments
      .map(({ user }) => ({
        name: user.name?.trim() || null,
        rating: Number(user.partnerProfile?.rating ?? 0),
      }))
      .sort((a, b) => b.rating - a.rating);

    const ratedPartners = partners.filter((partner) => partner.rating > 0);
    const averageRating = ratedPartners.length
      ? Number(
          (
            ratedPartners.reduce((sum, partner) => sum + partner.rating, 0) /
            ratedPartners.length
          ).toFixed(1),
        )
      : null;

    return {
      ...service,
      partnerSummary: {
        partnerCount: partners.length,
        partnerNames: partners
          .map((partner) => partner.name)
          .filter((name): name is string => Boolean(name))
          .slice(0, 3),
        averageRating,
      },
    };
  }

  async getSingleService(id: string) {
    const service = await this.prisma.service.findUnique({
      where: {
        id,
        isActive: true,
        isDeleted: false,
      },
      include: {
        category: true,
      },
    });

    if (!service) {
      throw new NotFoundException('Service not found');
    }

    return service;
  }

  /*
   * The package decides how its price is counted and how long the work takes; its options follow it, exactly as they
   * do when the package is created above. Without this, a package edited to "fixed" keeps options still priced per
   * unit - and the card, the cart, the quantity limit and the work clock all read the option, not the package
   * (owner, 2026-12-30). Orders already placed keep their own snapshot and are untouched.
   */
  async updateSingleService(id: string, data: UpdateServiceDto) {
    const optionsFollow = {
      ...(data.priceUnit !== undefined ? { priceUnit: data.priceUnit } : {}),
      ...(data.durationMin !== undefined ? { durationMin: data.durationMin } : {}),
    };
    if (Object.keys(optionsFollow).length === 0) {
      return this.prisma.service.update({ where: { id }, data });
    }
    const [service] = await this.prisma.$transaction([
      this.prisma.service.update({ where: { id }, data }),
      this.prisma.serviceVariant.updateMany({
        where: { serviceId: id, isDeleted: false },
        data: optionsFollow,
      }),
    ]);
    return service;
  }

  async deleteSingleService(id: string) {
    return this.prisma.service.update({
      where: {
        id,
      },
      data: {
        isDeleted: true,
      },
    });
  }

  async discoverPartners(query: DiscoverPartnersQueryDto) {
    const {
      serviceId,
      categoryId,
      latitude,
      longitude,
      radiusKm = 25,
      search,
    } = query;
    // 1. Load the partners from the database
    const partners = await this.prisma.partnerProfile.findMany({
      where: {
        isBlockedForNegative: false,
        user: {
          status: 'ACTIVE',
          name: search ? { contains: search, mode: 'insensitive' } : undefined,
          serviceAssignments: serviceId
            ? { some: { serviceId, isActive: true } }
            : categoryId
              ? { some: { service: { categoryId }, isActive: true } }
              : undefined,
        },
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            mobileNumber: true,
            profilePhoto: true,
            status: true,
            addresses: true,
          },
        },
        kyc: {
          select: { status: true },
        },
      },
    });
    // 2. If a GPS location was given, measure the distance with Haversine and filter on it
    let results = partners.map((partner) => {
      let distanceKm: number | null = null;
      if (latitude !== undefined && longitude !== undefined) {
        // Take the coordinates of the partner's default address, or their first one
        const partnerAddress =
          partner.user.addresses.find((a) => a.isDefault) ||
          partner.user.addresses[0];
        if (partnerAddress?.latitude && partnerAddress?.longitude) {
          distanceKm = this.calculateHaversineDistance(
            latitude,
            longitude,
            Number(partnerAddress.latitude),
            Number(partnerAddress.longitude),
          );
        }
      }
      return {
        ...partner,
        distanceKm: distanceKm !== null ? Number(distanceKm.toFixed(1)) : null,
      };
    });
    // 3. Radius filtering (when the client gave a location and the distance falls outside the radius)
    if (latitude !== undefined && longitude !== undefined && radiusKm) {
      results = results.filter(
        (p) => p.distanceKm === null || p.distanceKm <= radiusKm,
      );
    }
    // 4. Ordered by the PRD rule: Rating (highest first) ➝ Online status (active first) ➝ Distance (closest first)
    results.sort((a, b) => {
      // Online status comes first
      if (a.isAvailable !== b.isAvailable) {
        return a.isAvailable ? -1 : 1;
      }
      // Sort by rating
      const ratingDiff = Number(b.rating) - Number(a.rating);
      if (ratingDiff !== 0) return ratingDiff;
      // Sort by distance
      if (a.distanceKm !== null && b.distanceKm !== null) {
        return a.distanceKm - b.distanceKm;
      }
      return 0;
    });
    return results;
  }
  // The Haversine formula
  private calculateHaversineDistance(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const R = 6371; // the Earth's radius, in kilometres
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }
}
