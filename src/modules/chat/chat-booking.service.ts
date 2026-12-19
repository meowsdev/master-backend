import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfirmationStatus, MessageType, PaymentMode } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { findFreeReferenceCode } from '../orders/order-reference';
import {
  commissionFor,
  partnerCommissionPercent,
} from '../orders/orders.helpers';
import { settlementWrite } from '../orders/order-payment-and-tip';
import { SENDER_SELECT, withSenderDisplayName } from './message-sender';
import { userDisplayName } from '../../common/contact-privacy';

/**
 * What the in-chat booking form sends. `ChatService` only forwards this call, so the shape was written out
 * twice, once in each file; now the facade imports it and the two can never drift.
 */
export type InChatBookingInput = {
  conversationId: string;
  serviceId: string;
  partnerId?: string;
  customPrice?: number;
  addressText?: string;
  preferredTime?: string;
  notes?: string;
  paymentMode?: PaymentMode | string;
};

@Injectable()
export class ChatBookingService {
  constructor(private readonly prisma: PrismaService) {}

  async createInChatBooking(userId: string, data: InChatBookingInput) {
    return this.prisma.$transaction(async (tx) => {
      // 1. Get or create client profile
      let clientProfile = await tx.clientProfile.findUnique({
        where: { userId },
      });
      if (!clientProfile) {
        clientProfile = await tx.clientProfile.create({
          data: { userId },
        });
      }

      // 2. Validate service. Its category also says which of the two kinds this order is
      // (docs/digital-service.md); the kind is copied onto the order and never read from the category again.
      const service = await tx.service.findUnique({
        where: { id: data.serviceId },
        include: { category: { select: { kind: true } } },
      });
      if (!service) {
        throw new NotFoundException('Service not found');
      }

      // 3. Resolve partner profile
      let partnerProfileId: string | null = null;
      if (data.partnerId) {
        const prov = await tx.partnerProfile.findUnique({
          where: { id: data.partnerId },
          select: { id: true },
        });
        if (prov) {
          partnerProfileId = prov.id;
        } else {
          const provByUser = await tx.partnerProfile.findUnique({
            where: { userId: data.partnerId },
            select: { id: true },
          });
          if (provByUser) partnerProfileId = provByUser.id;
        }
      }

      // Fallback to first available partner
      if (!partnerProfileId) {
        const anyPartner = await tx.partnerProfile.findFirst({
          select: { id: true },
        });
        if (anyPartner) {
          partnerProfileId = anyPartner.id;
        } else {
          const defaultProvUser = await tx.user.findFirst({
            where: { role: 'PARTNER' },
          });
          if (defaultProvUser) {
            const newProv = await tx.partnerProfile.create({
              data: { userId: defaultProvUser.id },
            });
            partnerProfileId = newProv.id;
          }
        }
      }

      if (!partnerProfileId) {
        throw new BadRequestException(
          'No partner profile available to assign this order.',
        );
      }

      const originalPrice = data.customPrice ?? Number(service.basePrice);
      const commissionRate = await partnerCommissionPercent(
        tx,
        partnerProfileId,
      );
      const adminCommission = commissionFor(originalPrice, commissionRate);
      const totalPrice = originalPrice;

      // 4. Create Order
      const order = await tx.order.create({
        data: {
          referenceCode: await findFreeReferenceCode(tx),
          serviceKind: service.category.kind,
          clientId: clientProfile.id,
          partnerId: partnerProfileId,
          serviceId: service.id,
          originalPrice,
          adminCommission,
          commissionRate,
          // The client books from their own chat.
          createdByRole: 'CLIENT',
          createdById: userId,
          totalPrice,
          advancePaid: 0,
          dueAmount: totalPrice,
          orderStatus: 'PENDING',
          paymentStatus: 'UNPAID',
        },
        include: {
          service: true,
          partner: {
            include: {
              user: true,
            },
          },
          client: {
            include: {
              user: true,
            },
          },
        },
      });

      // 5. Record how this order is to be settled (the columns that were OrderPaymentAndTip).
      await tx.order.update({
        where: { id: order.id },
        data: settlementWrite(
          {
            paymentMode: (data.paymentMode as PaymentMode) ?? PaymentMode.CASH,
            serviceAmountPaid: 0,
            confirmationStatus: ConfirmationStatus.PENDING,
          },
          { first: true },
        ),
      });

      // 6. Save automated Confirmation Message in Chat
      const shortOrderId = order.id.slice(0, 8).toUpperCase();
      const systemMessageText = JSON.stringify({
        type: 'ORDER_CONFIRMED',
        orderId: order.id,
        shortOrderId,
        serviceName: service.name,
        price: totalPrice,
        address: data.addressText || 'Client Address',
        preferredTime: data.preferredTime || 'Today, Fast Dispatch',
        paymentMode: data.paymentMode ?? 'CASH',
        status: 'PENDING',
        warranty: '3-Day Free Warranty Included',
      });

      const message = await tx.message.create({
        data: {
          sessionId: data.conversationId,
          senderId: userId,
          text: systemMessageText,
          type: MessageType.SYSTEM,
          isSend: true,
        },
        include: {
          sender: { select: SENDER_SELECT },
        },
      });

      await tx.chatSession.update({
        where: { id: data.conversationId },
        data: { updatedAt: new Date() },
      });

      return {
        order,
        message: withSenderDisplayName(message),
      };
    });
  }

  async assignPartnerToConversation(
    conversationId: string,
    partnerIdentifier: string,
    assignedByUserId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const session = await tx.chatSession.findUnique({
        where: { id: conversationId },
        include: {
          service: true,
          clientProfile: { include: { user: true } },
        },
      });

      if (!session) {
        throw new NotFoundException('Conversation not found');
      }

      // 1. Resolve Partner User and Profile
      let partnerUser = await tx.user.findFirst({
        where: {
          id: partnerIdentifier,
          role: 'PARTNER',
          status: 'ACTIVE',
        },
        include: { partnerProfile: true },
      });

      if (!partnerUser) {
        const byProfile = await tx.partnerProfile.findUnique({
          where: { id: partnerIdentifier },
          include: { user: true },
        });
        if (byProfile?.user) {
          partnerUser = { ...byProfile.user, partnerProfile: byProfile };
        }
      }

      if (!partnerUser) {
        throw new BadRequestException('Active partner not found');
      }

      let partnerProfile = partnerUser.partnerProfile;
      if (!partnerProfile) {
        partnerProfile = await tx.partnerProfile.create({
          data: {
            userId: partnerUser.id,
            isAvailable: true,
            rating: 5.0,
            experienceYears: 3,
          },
        });
      }

      // 2. Ensure Service Assignee
      await tx.serviceAssignee.upsert({
        where: {
          userId_serviceId: {
            userId: partnerUser.id,
            serviceId: session.serviceId,
          },
        },
        update: { isActive: true },
        create: {
          userId: partnerUser.id,
          serviceId: session.serviceId,
          isActive: true,
        },
      });

      // 3. Update Chat Session
      const updatedSession = await tx.chatSession.update({
        where: { id: conversationId },
        data: {
          partnerId: partnerUser.id,
          updatedAt: new Date(),
        },
      });

      // 4. Register Partner as Active Chat Participant
      await tx.chatParticipant.upsert({
        where: {
          sessionId_userId: {
            sessionId: conversationId,
            userId: partnerUser.id,
          },
        },
        update: {
          isActive: true,
          leftAt: null,
        },
        create: {
          sessionId: conversationId,
          userId: partnerUser.id,
          isActive: true,
        },
      });

      // 5. Update Any Active Order for this Client & Service
      const activeOrder = await tx.order.findFirst({
        where: {
          clientId: session.clientProfileId,
          serviceId: session.serviceId,
          orderStatus: {
            in: ['PENDING', 'ACCEPTED', 'IN_PROGRESS'],
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      if (activeOrder) {
        await tx.order.update({
          where: { id: activeOrder.id },
          data: {
            partnerId: partnerProfile.id,
          },
        });
      }

      // 6. Post Confirmation Message in Chat
      const partnerName = userDisplayName(partnerUser);
      const message = await tx.message.create({
        data: {
          sessionId: conversationId,
          senderId: assignedByUserId,
          text: `👨‍🔧 Verified Partner "${partnerName}" has been assigned to this consultation & order. Partner will arrive according to the schedule.`,
          type: MessageType.SYSTEM,
          isSend: true,
        },
        include: {
          sender: { select: SENDER_SELECT },
        },
      });

      return {
        session: updatedSession,
        partner: partnerUser,
        message: withSenderDisplayName(message),
        orderId: activeOrder?.id,
      };
    });
  }
}
