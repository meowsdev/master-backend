import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class ChatSessionService {
  constructor(private readonly prisma: PrismaService) {}

  async getOrCreateConversation(data: {
    serviceId: string;
    clientProfileId: string;
    partnerId?: string;
  }) {
    const clientProfile = await this.prisma.clientProfile.findUnique({
      where: {
        id: data.clientProfileId,
      },
      select: {
        userId: true,
      },
    });

    if (!clientProfile) {
      throw new NotFoundException('Client profile not found');
    }

    // One chat per client per MAIN service: every sub-service of AC Repair shares the
    // same conversation, and each order inside it gets its own tab (Message.orderId).
    const service = await this.prisma.service.findUnique({
      where: { id: data.serviceId },
      select: { categoryId: true },
    });
    if (!service) {
      throw new NotFoundException('Service not found');
    }

    return this.prisma.$transaction(async (tx) => {
      let session = await tx.chatSession.findUnique({
        where: {
          clientProfileId_categoryId: {
            clientProfileId: data.clientProfileId,
            categoryId: service.categoryId,
          },
        },
        include: {
          participants: {
            include: {
              user: true,
            },
          },
        },
      });

      // Resolve partner User ID if partnerId was supplied (either User ID or PartnerProfile ID)
      let resolvedPartnerUserId: string | null = null;
      if (data.partnerId) {
        const directUser = await tx.user.findUnique({
          where: { id: data.partnerId },
          select: { id: true },
        });
        if (directUser) {
          resolvedPartnerUserId = directUser.id;
        } else {
          const provProfile = await tx.partnerProfile.findUnique({
            where: { id: data.partnerId },
            select: { userId: true },
          });
          if (provProfile) {
            resolvedPartnerUserId = provProfile.userId;
          }
        }
      }

      // Resolve counselor if this is a client-counselor flow
      let assignedCounselorId: string | null = null;
      let assignedPartnerId: string | null = resolvedPartnerUserId;

      if (!assignedPartnerId) {
        let counselor = await tx.counselorProfile.findFirst({
          where: {
            user: {
              status: 'ACTIVE',
            },
          },
          orderBy: [
            { isOnline: 'desc' },
            { activeChatCount: 'asc' },
          ],
        });

        if (!counselor) {
          const counselorUser = await tx.user.findFirst({
            where: {
              role: UserRole.COUNSELOR,
              status: 'ACTIVE',
            },
          });
          if (counselorUser) {
            counselor = await tx.counselorProfile.upsert({
              where: { userId: counselorUser.id },
              update: { isOnline: true },
              create: {
                userId: counselorUser.id,
                isOnline: true,
                activeChatCount: 0,
              },
            });
          }
        }

        if (counselor) {
          assignedCounselorId = counselor.userId;
        }
      }

      const flowType = assignedPartnerId
        ? 'CLIENT_PARTNER'
        : 'CLIENT_COUNSELOR';

      if (session) {
        // Ensure client is registered as active participant
        await tx.chatParticipant.upsert({
          where: {
            sessionId_userId: {
              sessionId: session.id,
              userId: clientProfile.userId,
            },
          },
          update: {
            isActive: true,
            leftAt: null,
          },
          create: {
            sessionId: session.id,
            userId: clientProfile.userId,
            isActive: true,
          },
        });

        // Ensure counselor is assigned and registered as participant if missing
        if (!session.counselorId && assignedCounselorId) {
          await tx.chatSession.update({
            where: { id: session.id },
            data: { counselorId: assignedCounselorId, assignedAt: new Date() },
          });
          await tx.chatParticipant.upsert({
            where: {
              sessionId_userId: {
                sessionId: session.id,
                userId: assignedCounselorId,
              },
            },
            update: {
              isActive: true,
              leftAt: null,
            },
            create: {
              sessionId: session.id,
              userId: assignedCounselorId,
              isActive: true,
            },
          });
        } else if (session.counselorId) {
          await tx.chatParticipant.upsert({
            where: {
              sessionId_userId: {
                sessionId: session.id,
                userId: session.counselorId,
              },
            },
            update: {
              isActive: true,
              leftAt: null,
            },
            create: {
              sessionId: session.id,
              userId: session.counselorId,
              isActive: true,
            },
          });
        }

        if (resolvedPartnerUserId) {
          await tx.chatParticipant.upsert({
            where: {
              sessionId_userId: {
                sessionId: session.id,
                userId: resolvedPartnerUserId,
              },
            },
            update: {
              isActive: true,
              leftAt: null,
            },
            create: {
              sessionId: session.id,
              userId: resolvedPartnerUserId,
              isActive: true,
            },
          });
          if (!session.partnerId) {
            await tx.chatSession.update({
              where: { id: session.id },
              data: { partnerId: resolvedPartnerUserId },
            });
          }
        }

        return tx.chatSession.findUnique({
          where: { id: session.id },
          include: {
            participants: {
              include: {
                user: true,
              },
            },
          },
        });
      }

      session = await tx.chatSession.create({
        data: {
          clientId: clientProfile.userId,
          clientProfileId: data.clientProfileId,
          categoryId: service.categoryId,
          // The service the chat was opened from; the unique key is the main service.
          serviceId: data.serviceId,
          counselorId: assignedCounselorId,
          partnerId: assignedPartnerId,
          flowType,
          assignedAt: assignedCounselorId || assignedPartnerId ? new Date() : null,
        },
        include: {
          participants: {
            include: { user: true },
          },
        },
      });

      await tx.chatParticipant.upsert({
        where: {
          sessionId_userId: {
            sessionId: session.id,
            userId: clientProfile.userId,
          },
        },
        update: {
          isActive: true,
          leftAt: null,
        },
        create: {
          sessionId: session.id,
          userId: clientProfile.userId,
          isActive: true,
        },
      });

      if (assignedCounselorId) {
        await tx.chatParticipant.upsert({
          where: {
            sessionId_userId: {
              sessionId: session.id,
              userId: assignedCounselorId,
            },
          },
          update: {
            isActive: true,
            leftAt: null,
          },
          create: {
            sessionId: session.id,
            userId: assignedCounselorId,
            isActive: true,
          },
        });

        await tx.counselorProfile.updateMany({
          where: {
            userId: assignedCounselorId,
          },
          data: {
            activeChatCount: { increment: 1 },
          },
        });
      }

      if (assignedPartnerId) {
        await tx.chatParticipant.upsert({
          where: {
            sessionId_userId: {
              sessionId: session.id,
              userId: assignedPartnerId,
            },
          },
          update: {
            isActive: true,
            leftAt: null,
          },
          create: {
            sessionId: session.id,
            userId: assignedPartnerId,
            isActive: true,
          },
        });
      }

      return tx.chatSession.findUnique({
        where: { id: session.id },
        include: {
          participants: {
            include: {
              user: true,
            },
          },
        },
      });
    });
  }

  async setCounselorOnlineStatus(userId: string, isOnline: boolean) {
    const counselor = await this.prisma.counselorProfile.findUnique({
      where: { userId },
    });
    if (!counselor) {
      throw new NotFoundException('Counselor profile not found');
    }
    return this.prisma.counselorProfile.update({
      where: { userId },
      data: { isOnline },
    });
  }

  async addParticipant(sessionId: string, userId: string) {
    return this.prisma.chatParticipant.upsert({
      where: {
        sessionId_userId: {
          sessionId,
          userId,
        },
      },
      update: {
        isActive: true,
        leftAt: null,
      },
      create: {
        sessionId,
        userId,
        isActive: true,
      },
      include: {
        user: true,
      },
    });
  }

  async leaveConversation(sessionId: string, userId: string) {
    return this.prisma.chatParticipant.updateMany({
      where: {
        sessionId,
        userId,
        isActive: true,
      },
      data: {
        isActive: false,
        leftAt: new Date(),
      },
    });
  }
}
