import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { settlementOf } from '../orders/order-payment-and-tip';
import { CreateLegalEscalationDto } from './dto/create-legal-escalation.dto';
import { partnerReviewOf } from '../partner-review/order-review';

export interface LegalDossier {
  incidentReportId: string;
  generatedAt: string | Date;
  orderSummary: {
    id: string;
    serviceName?: string | null;
    orderStatus: string;
    paymentStatus: string;
    totalPrice: any;
    advancePaid: any;
    dueAmount: any;
  };
  client: {
    name?: string | null;
    phone: string;
  };
  partner: {
    name?: string | null;
    phone: string;
    kycStatus?: string;
    nidNumber?: string | null;
    tradeLicenseNo?: string | null;
  };
  chatEvidenceCount: number;
  chatTranscript: Array<{
    sentAt: string | Date;
    sender: string;
    text?: string | null;
    fileUrl?: string | null;
  }>;
}

@Injectable()
export class LegalEscalationService {
  constructor(private readonly prisma: PrismaService) {}

  async escalateOrder(
    orderId: string,
    data: CreateLegalEscalationDto,
    escalatedByUserId?: string,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        partner: {
          include: {
            user: true,
            kyc: true,
          },
        },
        client: {
          include: {
            user: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return this.prisma.$transaction(async (tx) => {
      // 1. Mark the order escalated and, if it is running, hold it (this used to be the DISPUTED status). The status
      //    itself is not changed; the screens show an escalated order as Hold.
      const isRunning =
        order.orderStatus === 'ACCEPTED' || order.orderStatus === 'IN_PROGRESS';
      const updatedOrder = await tx.order.update({
        where: { id: orderId },
        data: {
          ...(isRunning
            ? {
                isOnHold: true,
                holdReason: 'Legal escalation',
                heldAt: new Date(),
              }
            : {}),
          legalEscalatedAt: new Date(),
        },
      });

      // 2. Lock Partner Account (Suspended & Unavailable)
      if (order.partner?.user?.id) {
        await tx.user.update({
          where: { id: order.partner.user.id },
          data: { status: 'SUSPENDED' },
        });

        await tx.partnerProfile.update({
          where: { id: order.partnerId },
          data: { isAvailable: false, isBlockedForNegative: true },
        });
      }

      // 3. Close all active chat slots for this client/partner
      await tx.activeChatSlot.updateMany({
        where: {
          clientId: order.clientId,
          partnerId: order.partnerId,
          status: 'ACTIVE',
        },
        data: {
          status: 'CLOSED',
        },
      });

      // 4. Log Counselor / System Audit entry if chat session exists
      const chatSession = await tx.chatSession.findFirst({
        where: {
          clientProfileId: order.clientId,
          partnerId: order.partnerId,
        },
      });

      if (escalatedByUserId && chatSession) {
        const counselor = await tx.counselorProfile.findUnique({
          where: { userId: escalatedByUserId },
        });

        if (counselor) {
          await tx.counselorAuditLog.create({
            data: {
              counselorId: counselor.id,
              sessionId: chatSession.id,
              actionType: 'NOTE_ADDED',
              remarks: `[LEGAL ESCALATION] ${data.reason}. GD: ${data.policeGdNumber || 'N/A'}. Action: ${data.actionNotes || 'Locked accounts'}`,
            },
          });
        }
      }

      return {
        message:
          'Legal escalation executed: Order held and marked escalated, partner account SUSPENDED, and chat slots CLOSED.',
        orderId: updatedOrder.id,
        escalationDetails: data,
        escalatedAt: new Date(),
      };
    });
  }

  async generateLegalReport(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        service: true,
        client: {
          include: {
            user: {
              include: {
                addresses: true,
              },
            },
          },
        },
        partner: {
          include: {
            user: true,
            kyc: true,
          },
        },
        specialist: {
          include: {
            user: true,
          },
        },
        revisions: true,
        reviews: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    // Fetch conversation / messages for this client and partner
    const messages = await this.prisma.message.findMany({
      where: {
        session: {
          clientProfileId: order.clientId,
          partnerId: order.partnerId,
        },
      },
      orderBy: { createdAt: 'asc' },
      include: {
        sender: {
          select: {
            name: true,
            role: true,
            mobileNumber: true,
          },
        },
      },
    });

    const reportDossier = {
      incidentReportId: `LEGAL-${order.id.slice(0, 8).toUpperCase()}`,
      generatedAt: new Date(),
      orderSummary: {
        id: order.id,
        serviceName: order.service?.name,
        orderStatus: order.orderStatus,
        paymentStatus: order.paymentStatus,
        originalPrice: order.originalPrice,
        adminCommission: order.adminCommission,
        additionalPrice: order.additionalPrice,
        totalPrice: order.totalPrice,
        advancePaid: order.advancePaid,
        dueAmount: order.dueAmount,
        createdAt: order.createdAt,
      },
      client: {
        name: order.client?.user?.name,
        phone: order.client?.user?.mobileNumber,
        email: order.client?.user?.email,
        addresses: order.client?.user?.addresses?.map((a) => a.addressText),
      },
      partner: {
        id: order.partner?.id,
        name: order.partner?.user?.name,
        phone: order.partner?.user?.mobileNumber,
        email: order.partner?.user?.email,
        rating: order.partner?.rating,
        walletBalance: order.partner?.walletBalance,
        kycStatus: order.partner?.kyc?.status,
        nidNumber: order.partner?.kyc?.nidNumber,
        tradeLicenseNo: order.partner?.kyc?.tradeLicenseNo,
      },
      specialist: order.specialist
        ? {
            name: order.specialist.user?.name,
            phone: order.specialist.user?.mobileNumber,
          }
        : null,
      payment: settlementOf(order),
      revisions: order.revisions,
      reviews: partnerReviewOf(order.reviews),
      chatEvidenceCount: messages.length,
      chatTranscript: messages.map((m) => ({
        sender: `${m.sender?.name || 'Unknown'} (${m.sender?.role || 'USER'})`,
        phone: m.sender?.mobileNumber,
        text: m.text,
        fileUrl: m.fileUrl,
        sentAt: m.createdAt,
      })),
    };

    const printableHtml = this.renderPrintableHtml(reportDossier);

    return {
      dossier: reportDossier,
      printableHtml,
    };
  }

  async getEscalatedCases() {
    return this.prisma.order.findMany({
      where: {
        legalEscalatedAt: { not: null },
      },
      orderBy: { legalEscalatedAt: 'desc' },
      include: {
        service: true,
        client: {
          include: {
            user: {
              select: { name: true, mobileNumber: true },
            },
          },
        },
        partner: {
          include: {
            user: {
              select: { name: true, mobileNumber: true },
            },
          },
        },
      },
    });
  }

  private renderPrintableHtml(dossier: LegalDossier): string {
    return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Legal Audit Dossier - ${dossier.incidentReportId}</title>
  <style>
    body { font-family: 'Helvetica Neue', Arial, sans-serif; padding: 30px; color: #1e293b; line-height: 1.5; }
    h1 { color: #0f172a; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px; font-size: 22px; }
    h2 { color: #334155; font-size: 16px; margin-top: 24px; border-bottom: 1px solid #cbd5e1; padding-bottom: 4px; }
    .badge-disputed { background: #fee2e2; color: #b91c1c; padding: 3px 8px; border-radius: 4px; font-weight: bold; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 13px; }
    th, td { border: 1px solid #e2e8f0; padding: 8px 12px; text-align: left; }
    th { background: #f8fafc; color: #475569; width: 25%; }
    .chat-box { background: #f8fafc; border: 1px solid #e2e8f0; padding: 12px; border-radius: 6px; margin-top: 10px; max-height: 400px; overflow-y: auto; font-size: 12px; }
    .chat-msg { padding: 4px 0; border-bottom: 1px dashed #e2e8f0; }
  </style>
</head>
<body>
  <h1>Official Incident & Legal Evidence Report</h1>
  <p><strong>Report Reference:</strong> ${dossier.incidentReportId} | <strong>Generated:</strong> ${new Date(dossier.generatedAt).toLocaleString()}</p>

  <h2>1. Order Summary</h2>
  <table>
    <tr><th>Order ID</th><td>${dossier.orderSummary.id}</td><th>Service</th><td>${dossier.orderSummary.serviceName || 'N/A'}</td></tr>
    <tr><th>Status</th><td><span class="badge-disputed">${dossier.orderSummary.orderStatus}</span></td><th>Payment Status</th><td>${dossier.orderSummary.paymentStatus}</td></tr>
    <tr><th>Total Price</th><td>${dossier.orderSummary.totalPrice} BDT</td><th>Advance / Due</th><td>${dossier.orderSummary.advancePaid} / ${dossier.orderSummary.dueAmount} BDT</td></tr>
  </table>

  <h2>2. Parties Involved</h2>
  <table>
    <tr><th>Client Name</th><td>${dossier.client.name || 'N/A'}</td><th>Client Phone</th><td>${dossier.client.phone}</td></tr>
    <tr><th>Partner Agency / Name</th><td>${dossier.partner.name || 'N/A'}</td><th>Partner Phone</th><td>${dossier.partner.phone}</td></tr>
    <tr><th>Partner KYC Status</th><td>${dossier.partner.kycStatus || 'UNVERIFIED'}</td><th>NID / Trade License</th><td>${dossier.partner.nidNumber || 'N/A'} / ${dossier.partner.tradeLicenseNo || 'N/A'}</td></tr>
  </table>

  <h2>3. Chat & Communication Evidence (${dossier.chatEvidenceCount} messages)</h2>
  <div class="chat-box">
    ${dossier.chatTranscript
      .map(
        (t) =>
          `<div class="chat-msg"><strong>[${new Date(t.sentAt).toLocaleTimeString()}] ${t.sender}:</strong> ${t.text || (t.fileUrl ? '[Attached File]' : '')}</div>`,
      )
      .join('')}
  </div>
</body>
</html>
    `;
  }
}
