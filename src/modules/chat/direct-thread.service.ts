import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UserRole, UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * A client's own thread with one partner, opened from the Inbox (owner, 2026-12-31).
 *
 * It is a ChatSession like any other -- same messages, same socket, same calls -- told apart by
 * `directPartnerId` holding that partner's user id (see category-chat.ts). It never holds an order: an order
 * is a tab inside the client's chat for the main service, which is the `directPartnerId = ''` row and is not
 * touched here.
 *
 * A ChatSession needs a service and a main service, so the thread is filed under the service the client was
 * looking at when they opened it, or, when they were looking at "All", the first skill the partner offers.
 * That only decides where the thread is filed; what is said in it is not limited to that service.
 *
 * **Only a client starts one** (owner, 2026-12-31). A partner answers whoever wrote to them; they are given
 * no way to go looking for people to write to, in the app's UI or here.
 */
@Injectable()
export class DirectThreadService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrCreate(data: {
    clientUserId: string;
    clientRole: string;
    partnerUserId: string;
    serviceId?: string;
  }) {
    if (data.clientRole !== UserRole.CLIENT) {
      throw new ForbiddenException('Only a client can start a chat with a partner');
    }
    if (data.clientUserId === data.partnerUserId) {
      throw new BadRequestException('You cannot message yourself');
    }

    const partner = await this.prisma.user.findFirst({
      where: {
        id: data.partnerUserId,
        status: UserStatus.ACTIVE,
        // Blocked or banned on the partner side: they are still a client, but nobody can hire or message them
        // as a partner (owner, 2026-12-09).
        partnerProfile: { is: { partnerStatus: UserStatus.ACTIVE } },
      },
      select: { id: true },
    });
    if (!partner) throw new NotFoundException('Partner not found');

    const serviceId = await this.fileUnder(data.partnerUserId, data.serviceId);
    const service = await this.prisma.service.findUnique({
      where: { id: serviceId },
      select: { categoryId: true },
    });
    if (!service) throw new NotFoundException('Service not found');

    const clientProfile = await this.clientProfileOf(data.clientUserId);

    const existing = await this.prisma.chatSession.findFirst({
      where: {
        clientProfileId: clientProfile.id,
        categoryId: service.categoryId,
        directPartnerId: data.partnerUserId,
      },
    });
    if (existing) return existing;

    return this.prisma.$transaction(async (tx) => {
      const session = await tx.chatSession.create({
        data: {
          clientId: data.clientUserId,
          clientProfileId: clientProfile.id,
          categoryId: service.categoryId,
          serviceId,
          // Kept beside directPartnerId so every reader that already knows `partnerId` -- the conversation
          // list, the access rules, the call scopes -- sees this thread's partner without a new join.
          partnerId: data.partnerUserId,
          directPartnerId: data.partnerUserId,
          flowType: 'CLIENT_PARTNER',
          assignedAt: new Date(),
        },
      });

      for (const userId of [data.clientUserId, data.partnerUserId]) {
        await tx.chatParticipant.create({
          data: { sessionId: session.id, userId, isActive: true },
        });
      }

      return session;
    });
  }

  /** The client's profile row, made the first time they talk to anyone, as the conversation route does. */
  private async clientProfileOf(userId: string) {
    const existing = await this.prisma.clientProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (existing) return existing;
    return this.prisma.clientProfile.create({
      data: { userId },
      select: { id: true },
    });
  }

  /**
   * Which service the thread is filed under: the one the client was filtering by, or else the first skill
   * this partner offers. A partner with no skill set yet cannot be messaged -- there is nowhere to file it.
   */
  private async fileUnder(partnerUserId: string, wanted?: string) {
    if (wanted) {
      const service = await this.prisma.service.findFirst({
        where: { id: wanted, isActive: true, isDeleted: false },
        select: { id: true },
      });
      if (service) return service.id;
    }

    const skill = await this.prisma.serviceAssignee.findFirst({
      where: {
        userId: partnerUserId,
        isActive: true,
        service: { isActive: true, isDeleted: false },
      },
      orderBy: { createdAt: 'asc' },
      select: { serviceId: true },
    });
    if (!skill) {
      throw new BadRequestException('This partner has no service yet');
    }
    return skill.serviceId;
  }
}
