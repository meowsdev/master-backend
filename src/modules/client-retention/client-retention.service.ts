import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CreateClientRetentionDto,
  UpdateClientRetentionDto,
} from './dto/client-retention.dto';
import {
  assertClientExists,
  assertPartnerExists,
} from '../../common/load-profile';
import { PARTNER_AND_CLIENT_INCLUDE } from '../../common/party-user-include';

@Injectable()
export class ClientRetentionService {
  constructor(private readonly prisma: PrismaService) {}

  async create(data: CreateClientRetentionDto) {
    await this.assertPartner(data.partnerId);
    await this.assertClient(data.clientId);

    return this.prisma.clientRetention.upsert({
      where: {
        partnerId_clientId: {
          partnerId: data.partnerId,
          clientId: data.clientId,
        },
      },
      update: {
        isChatActive: data.isChatActive ?? true,
        removedReason: data.removedReason,
      },
      create: {
        partnerId: data.partnerId,
        clientId: data.clientId,
        isChatActive: data.isChatActive ?? true,
        removedReason: data.removedReason,
      },
      include: this.includeRelations(),
    });
  }

  findAll() {
    return this.prisma.clientRetention.findMany({
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  findByPartner(partnerId: string) {
    return this.prisma.clientRetention.findMany({
      where: { partnerId },
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  findByClient(clientId: string) {
    return this.prisma.clientRetention.findMany({
      where: { clientId },
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  async findOne(id: string) {
    const retention = await this.prisma.clientRetention.findUnique({
      where: { id },
      include: this.includeRelations(),
    });

    if (!retention) {
      throw new NotFoundException('Client retention not found');
    }

    return retention;
  }

  async update(id: string, data: UpdateClientRetentionDto) {
    await this.findOne(id);

    return this.prisma.clientRetention.update({
      where: { id },
      data,
      include: this.includeRelations(),
    });
  }

  async deactivate(id: string, removedReason?: string) {
    await this.findOne(id);

    return this.prisma.clientRetention.update({
      where: { id },
      data: {
        isChatActive: false,
        removedReason,
      },
      include: this.includeRelations(),
    });
  }

  async remove(id: string) {
    await this.findOne(id);

    await this.prisma.clientRetention.delete({
      where: { id },
    });

    return { message: 'Client retention deleted successfully' };
  }

  private includeRelations() {
    return { ...PARTNER_AND_CLIENT_INCLUDE };
  }

  private assertPartner(partnerId: string) {
    return assertPartnerExists(this.prisma, partnerId);
  }

  private assertClient(clientId: string) {
    return assertClientExists(this.prisma, clientId);
  }
}
