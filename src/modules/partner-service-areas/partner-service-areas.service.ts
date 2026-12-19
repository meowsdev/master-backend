import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { LocationsService } from '../locations/locations.service';
import { ServiceAreaDto } from './dto/set-service-areas.dto';

/** The upazilas a partner takes orders in. Order dispatch reads them; only the partner changes them. */
@Injectable()
export class PartnerServiceAreasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly locations: LocationsService,
  ) {}

  async list(userId: string) {
    const partner = await this.findPartner(userId);
    return this.prisma.partnerServiceArea.findMany({
      where: { partnerId: partner.id },
      orderBy: [{ districtId: 'asc' }, { upazilaId: 'asc' }],
      select: { districtId: true, upazilaId: true },
    });
  }

  /** Replaces the whole set in one go, so the screen's list is always exactly what is saved. */
  async replace(userId: string, areas: ServiceAreaDto[]) {
    const partner = await this.findPartner(userId);

    const unique = [
      ...new Map(areas.map((area) => [area.upazilaId, area])).values(),
    ];
    const invalid = unique.find(
      (area) =>
        !this.locations.isValidLocation(area.districtId, area.upazilaId),
    );
    if (invalid)
      throw new BadRequestException(
        'One of the upazilas does not belong to its district',
      );

    await this.prisma.$transaction([
      this.prisma.partnerServiceArea.deleteMany({
        where: { partnerId: partner.id },
      }),
      this.prisma.partnerServiceArea.createMany({
        data: unique.map(({ districtId, upazilaId }) => ({
          partnerId: partner.id,
          districtId,
          upazilaId,
        })),
      }),
    ]);
    return this.list(userId);
  }

  // The partner comes from the session, never from the request, so nobody edits another partner's areas.
  private async findPartner(userId: string) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');
    return partner;
  }
}
