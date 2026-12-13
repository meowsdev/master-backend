import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ChatSlotStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CreateActiveChatSlotDto,
  UpdateActiveChatSlotDto,
} from './dto/active-chat-slot.dto';
import {
  assertClientExists,
  assertPartnerExists,
  assertServiceAvailable,
} from '../../common/load-profile';
import { PARTNER_AND_CLIENT_INCLUDE } from '../../common/party-user-include';

@Injectable()
export class ActiveChatSlotService {
  constructor(private readonly prisma: PrismaService) {}

  async create(data: CreateActiveChatSlotDto) {
    await this.assertPartner(data.partnerId);
    await this.assertClient(data.clientId);
    await this.assertService(data.serviceId);

    const runnitnOrder = await this.prisma.order.findFirst({
      where: {
        clientId: data.clientId,
        orderStatus: 'IN_PROGRESS',
        partnerId: {
          not: data.partnerId,
        },
      },
      include: {
        partner: {
          include: {
            user: {
              select: {
                name: true,
              },
            },
          },
        },
      },
    });

    if (runnitnOrder) {
      throw new BadRequestException(
        `Cannot switch partner. You currently have an active order in progress with ${runnitnOrder.partner.user.name || 'another partner'}. Please complete that order before switching partners. `,
      );
    }

    await this.prisma.activeChatSlot.updateMany({
      where: {
        clientId: data.clientId,
        partnerId: { not: data.partnerId },
        status: { in: [ChatSlotStatus.ACTIVE, ChatSlotStatus.PAUSED] },
      },
      data: {
        status: ChatSlotStatus.CLOSED,
      },
    });

    const existingSlot = await this.prisma.activeChatSlot.findFirst({
      where: {
        partnerId: data.partnerId,
        clientId: data.clientId,
        serviceId: data.serviceId,
      },
    });

    if (existingSlot) {
      return this.prisma.activeChatSlot.update({
        where: {
          id: existingSlot.id,
        },
        data: {
          status: ChatSlotStatus.ACTIVE,
        },
        include: this.includeRelations(),
      });
    }

    return this.prisma.activeChatSlot.create({
      data: {
        partnerId: data.partnerId,
        clientId: data.clientId,
        serviceId: data.serviceId,
        status: data.status ?? ChatSlotStatus.ACTIVE,
      },
      include: this.includeRelations(),
    });
  }

  findAll() {
    return this.prisma.activeChatSlot.findMany({
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  findByPartner(partnerId: string) {
    return this.prisma.activeChatSlot.findMany({
      where: { partnerId },
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  findByClient(clientId: string) {
    return this.prisma.activeChatSlot.findMany({
      where: { clientId },
      orderBy: { createdAt: 'desc' },
      include: this.includeRelations(),
    });
  }

  async findOne(id: string) {
    const slot = await this.prisma.activeChatSlot.findUnique({
      where: { id },
      include: this.includeRelations(),
    });

    if (!slot) {
      throw new NotFoundException('Active chat slot not found');
    }

    return slot;
  }

  async update(id: string, data: UpdateActiveChatSlotDto) {
    await this.findOne(id);

    return this.prisma.activeChatSlot.update({
      where: { id },
      data,
      include: this.includeRelations(),
    });
  }

  async close(id: string) {
    await this.findOne(id);

    return this.prisma.activeChatSlot.update({
      where: { id },
      data: { status: ChatSlotStatus.CLOSED },
      include: this.includeRelations(),
    });
  }

  async remove(id: string) {
    await this.findOne(id);

    await this.prisma.activeChatSlot.delete({
      where: { id },
    });

    return { message: 'Active chat slot deleted successfully' };
  }

  private includeRelations() {
    return { ...PARTNER_AND_CLIENT_INCLUDE, service: true };
  }

  private assertPartner(partnerId: string) {
    return assertPartnerExists(this.prisma, partnerId);
  }

  private assertClient(clientId: string) {
    return assertClientExists(this.prisma, clientId);
  }

  private assertService(serviceId: string) {
    return assertServiceAvailable(this.prisma, serviceId);
  }
}
