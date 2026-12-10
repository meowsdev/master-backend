import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ExpenseClaimStatus,
  OrderStatus,
  UserRole,
  WithdrawalStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { UserEventPublisher } from '../order-dispatch/user-events';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { NotificationsService } from '../notifications/notifications.service';
import { DUE_CASH_STATUS } from '../provider-wallet/due-cash.service';

/** Who asks for the counts or the list. Without one (old callers), everything is counted, as for an admin. */
export interface RequestViewer {
  id: string;
  role: UserRole | string;
}

/** The kinds of request an admin answers, each with its own count and list. */
export type AdminRequestKind = 'STATUS' | 'WITHDRAWAL' | 'EXPENSE';

/** Socket event to every admin: a new request came in (popup + counts), or one was answered (counts only). */
export const ADMIN_REQUEST_EVENT = 'adminRequest';

export interface AdminRequestAlert {
  kind: AdminRequestKind;
  action: 'CREATED' | 'ANSWERED';
  /** The request (status request, withdrawal or expense claim). */
  id: string;
  /** The order it belongs to (status and expense requests). */
  orderId?: string | null;
  /** One short line for the popup, e.g. "কাজ শেষ · #A1B2C3 · Provaider". */
  text?: string;
}

/** The first words of an admin's bell line, by the kind of request. */
const ADMIN_REQUEST_TITLE: Record<AdminRequestKind, string> = {
  STATUS: 'নতুন রিকোয়েস্ট',
  WITHDRAWAL: 'নতুন উইথড্র রিকোয়েস্ট',
  EXPENSE: 'নতুন খরচের অনুরোধ',
};

const taka = (amount: number) => `৳${amount.toLocaleString('en-US')}`;

const statusKindLabel = (request: {
  toStatus: OrderStatus | null;
  onHold: boolean;
}) =>
  request.toStatus === OrderStatus.COMPLETED
    ? 'কাজ শেষ'
    : request.onHold
      ? 'Hold'
      : 'Cancel';

/**
 * Lets admins know a request waits for them (a live popup and the rail counts), and tells whoever asked how it was
 * answered (a message kept in their Support chat, plus a live popup when their app is open).
 *
 * Everything here is best effort and runs after the request itself was saved: a failure is logged and never undoes
 * or blocks the order, payment or withdrawal that raised it.
 */
@Injectable()
export class AdminRequestAlertsService {
  private readonly logger = new Logger(AdminRequestAlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    @Optional()
    @Inject(USER_EVENT_PUBLISHER)
    private readonly events?: UserEventPublisher,
  ) {}

  // ---- Counts and the list (the admin's "অনুমোদন" tab) ----

  /**
   * Cash a provider paid for their due (owner, 2026-12-09): an admin sees every waiting one, a counselor only those
   * sent to them (the counselor of the provider's latest cash order).
   */
  private dueCashWhere(viewer?: RequestViewer) {
    return {
      status: DUE_CASH_STATUS.PENDING,
      ...(viewer && viewer.role !== UserRole.ADMIN
        ? { receiverId: viewer.id }
        : {}),
    };
  }

  async counts(viewer?: RequestViewer) {
    const [statusRows, withdrawals, expenses, dueCash] = await Promise.all([
      this.prisma.orderStatusRequest.findMany({
        where: { state: 'PENDING' },
        select: { toStatus: true, onHold: true },
      }),
      this.prisma.withdrawalRequest.count({
        where: { status: WithdrawalStatus.PENDING },
      }),
      this.prisma.orderExpenseClaim.count({
        where: { status: ExpenseClaimStatus.PENDING },
      }),
      this.prisma.dueCashPayment.count({ where: this.dueCashWhere(viewer) }),
    ]);
    const status = {
      total: statusRows.length,
      COMPLETED: 0,
      HOLD: 0,
      CANCELLED: 0,
    };
    for (const row of statusRows) {
      if (row.toStatus === OrderStatus.COMPLETED) status.COMPLETED += 1;
      else if (row.onHold) status.HOLD += 1;
      else status.CANCELLED += 1;
    }
    return {
      status,
      withdrawals,
      expenses,
      dueCash,
      approvals: status.total + expenses + dueCash,
    };
  }

  /** Every waiting Work Complete / Hold / Cancel request and every cost claim waiting for an admin, oldest first. */
  async pendingList(viewer?: RequestViewer) {
    const orderSelect = {
      id: true,
      referenceCode: true,
      service: { select: { name: true } },
    } as const;
    const [requests, claims, cashPayments] = await Promise.all([
      this.prisma.orderStatusRequest.findMany({
        where: { state: 'PENDING' },
        orderBy: { createdAt: 'asc' },
        take: 200,
        select: {
          id: true,
          orderId: true,
          requestedByName: true,
          requestedByRole: true,
          toStatus: true,
          onHold: true,
          reason: true,
          billAmount: true,
          customerPaidAmount: true,
          createdAt: true,
          order: { select: orderSelect },
        },
      }),
      this.prisma.orderExpenseClaim.findMany({
        where: { status: ExpenseClaimStatus.PENDING },
        orderBy: { createdAt: 'asc' },
        take: 200,
        select: {
          id: true,
          orderId: true,
          claimedTotal: true,
          createdAt: true,
          submittedBy: { select: { name: true, role: true } },
          order: { select: orderSelect },
        },
      }),
      this.prisma.dueCashPayment.findMany({
        where: this.dueCashWhere(viewer),
        orderBy: { createdAt: 'asc' },
        take: 200,
        select: {
          id: true,
          orderId: true,
          amount: true,
          createdAt: true,
          provider: {
            select: {
              userId: true,
              companyName: true,
              user: { select: { name: true } },
            },
          },
          order: { select: orderSelect },
        },
      }),
    ]);
    const items = [
      ...requests.map((request) => ({
        id: request.id,
        type:
          request.toStatus === OrderStatus.COMPLETED
            ? 'COMPLETED'
            : request.onHold
              ? 'HOLD'
              : 'CANCELLED',
        orderId: request.orderId,
        referenceCode: request.order.referenceCode,
        serviceName: request.order.service?.name ?? null,
        requestedByName: request.requestedByName,
        requestedByRole: request.requestedByRole,
        reason: request.reason,
        amount:
          request.billAmount !== null
            ? Number(request.billAmount)
            : request.customerPaidAmount !== null
              ? Number(request.customerPaidAmount)
              : null,
        createdAt: request.createdAt,
      })),
      ...claims.map((claim) => ({
        id: claim.id,
        type: 'EXPENSE',
        orderId: claim.orderId,
        referenceCode: claim.order.referenceCode,
        serviceName: claim.order.service?.name ?? null,
        requestedByName: claim.submittedBy?.name ?? null,
        requestedByRole: claim.submittedBy?.role ?? null,
        reason: 'খরচ অনুমোদন',
        amount: Number(claim.claimedTotal),
        createdAt: claim.createdAt,
      })),
      // Answered right in the list ("টাকা পেয়েছি" / "পাইনি"); the order is the provider's latest cash order, if any.
      ...cashPayments.map((payment) => ({
        id: payment.id,
        type: 'DUE_CASH',
        orderId: payment.orderId,
        referenceCode: payment.order?.referenceCode ?? null,
        serviceName: payment.order?.service?.name ?? null,
        requestedByName:
          payment.provider.companyName || payment.provider.user.name,
        requestedByRole: 'PROVIDER',
        reason: 'ক্যাশ জমা (ডিউ)',
        amount: Number(payment.amount),
        createdAt: payment.createdAt,
        providerUserId: payment.provider.userId,
      })),
    ];
    return items.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  // ---- New requests: tell the admins ----

  async statusRequestCreated(requestId: string) {
    await this.safely('status request alert', async () => {
      const request = await this.prisma.orderStatusRequest.findUnique({
        where: { id: requestId },
        select: {
          orderId: true,
          toStatus: true,
          onHold: true,
          requestedByName: true,
          order: { select: { referenceCode: true } },
        },
      });
      if (!request) return;
      const text = [
        statusKindLabel(request),
        `#${request.order.referenceCode}`,
        request.requestedByName,
      ]
        .filter(Boolean)
        .join(' · ');
      await this.toAdmins({
        kind: 'STATUS',
        action: 'CREATED',
        id: requestId,
        orderId: request.orderId,
        text,
      });
    });
  }

  async withdrawalCreated(withdrawalId: string) {
    await this.safely('withdrawal alert', async () => {
      const withdrawal = await this.prisma.withdrawalRequest.findUnique({
        where: { id: withdrawalId },
        select: {
          amount: true,
          provider: {
            select: { companyName: true, user: { select: { name: true } } },
          },
        },
      });
      if (!withdrawal) return;
      const name =
        withdrawal.provider.companyName || withdrawal.provider.user.name;
      const text = ['উইথড্র', taka(Number(withdrawal.amount)), name]
        .filter(Boolean)
        .join(' · ');
      await this.toAdmins({
        kind: 'WITHDRAWAL',
        action: 'CREATED',
        id: withdrawalId,
        text,
      });
    });
  }

  async expenseClaimCreated(claimId: string) {
    await this.safely('expense alert', async () => {
      const claim = await this.prisma.orderExpenseClaim.findUnique({
        where: { id: claimId },
        select: {
          orderId: true,
          status: true,
          claimedTotal: true,
          order: { select: { referenceCode: true } },
        },
      });
      // Only costs that reached the admin queue (a technician's go to their provider first).
      if (!claim || claim.status !== ExpenseClaimStatus.PENDING) return;
      const text = [
        'খরচ',
        taka(Number(claim.claimedTotal)),
        `#${claim.order.referenceCode}`,
      ].join(' · ');
      await this.toAdmins({
        kind: 'EXPENSE',
        action: 'CREATED',
        id: claimId,
        orderId: claim.orderId,
        text,
      });
    });
  }

  /** A request left the queue (answered or taken back): the admins' counts refresh. */
  async answered(kind: AdminRequestKind, id: string, orderId?: string | null) {
    await this.safely('answered event', () =>
      this.toAdmins({ kind, action: 'ANSWERED', id, orderId: orderId ?? null }),
    );
  }

  // ---- Answers: tell whoever asked ----

  async statusRequestDecided(requestId: string) {
    await this.safely('status decision message', async () => {
      const request = await this.prisma.orderStatusRequest.findUnique({
        where: { id: requestId },
        select: {
          orderId: true,
          requestedById: true,
          toStatus: true,
          onHold: true,
          state: true,
          decisionNote: true,
          order: { select: { referenceCode: true } },
        },
      });
      if (!request || request.state === 'PENDING') return;
      const label = statusKindLabel(request);
      const isApproved = request.state === 'APPROVED';
      const head = `অর্ডার #${request.order.referenceCode}: আপনার "${label}" অনুরোধ ${isApproved ? 'অনুমোদন করা হয়েছে' : 'বাতিল করা হয়েছে'}।`;
      const note = request.decisionNote?.trim();
      // The bell, not the Support chat (owner, 2026-12-10): Support stays a real conversation.
      await this.notifications.notify({
        userId: request.requestedById,
        type: 'STATUS_REQUEST',
        title: head,
        body: note ? `${isApproved ? 'নোট' : 'কারণ'}: ${note}` : null,
        orderId: request.orderId,
      });
      await this.toAdmins({
        kind: 'STATUS',
        action: 'ANSWERED',
        id: requestId,
        orderId: request.orderId,
      });
    });
  }

  async withdrawalDecided(withdrawalId: string, deciderId: string | null) {
    await this.safely('withdrawal decision message', async () => {
      const withdrawal = await this.prisma.withdrawalRequest.findUnique({
        where: { id: withdrawalId },
        select: {
          amount: true,
          status: true,
          transactionRef: true,
          reviewNote: true,
          provider: { select: { userId: true } },
        },
      });
      if (!withdrawal || withdrawal.status === WithdrawalStatus.PENDING) return;
      const amount = taka(Number(withdrawal.amount));
      let text: string;
      if (withdrawal.status === WithdrawalStatus.PAID) {
        text = `আপনার ${amount} উইথড্র পাঠানো হয়েছে।${withdrawal.transactionRef ? `\nTrxID: ${withdrawal.transactionRef}` : ''}${withdrawal.reviewNote ? `\nনোট: ${withdrawal.reviewNote}` : ''}`;
      } else if (withdrawal.status === WithdrawalStatus.REJECTED) {
        text = `আপনার ${amount} উইথড্র রিকোয়েস্ট বাতিল করা হয়েছে। টাকা আপনার ব্যালেন্সে ফিরে এসেছে।${withdrawal.reviewNote ? `\nকারণ: ${withdrawal.reviewNote}` : ''}`;
      } else {
        // Taken back by the provider: nothing to tell them.
        await this.toAdmins({
          kind: 'WITHDRAWAL',
          action: 'ANSWERED',
          id: withdrawalId,
        });
        return;
      }
      await this.toMember(withdrawal.provider.userId, text, deciderId);
      this.events?.publishToUser(
        withdrawal.provider.userId,
        'withdrawalUpdated',
        { id: withdrawalId, status: withdrawal.status },
      );
      await this.toAdmins({
        kind: 'WITHDRAWAL',
        action: 'ANSWERED',
        id: withdrawalId,
      });
    });
  }

  // ---- Plumbing ----

  private async toAdmins(alert: AdminRequestAlert) {
    const admins = await this.prisma.user.findMany({
      where: { role: UserRole.ADMIN },
      select: { id: true },
    });
    for (const admin of admins) {
      this.events?.publishToUser(admin.id, ADMIN_REQUEST_EVENT, alert);
      // A waiting request is also kept in the admin's bell, so one that came in while they were away is still
      // there, unread, with the order behind it (owner, 2026-12-10).
      if (alert.action === 'CREATED' && alert.text)
        await this.notifications.notify({
          userId: admin.id,
          type: alert.kind === 'WITHDRAWAL' ? 'WITHDRAWAL' : 'STATUS_REQUEST',
          title: `${ADMIN_REQUEST_TITLE[alert.kind]}: ${alert.text}`,
          body: alert.orderId
            ? 'অনুমোদনের অপেক্ষায়। দেখতে এখানে চাপুন।'
            : 'অনুমোদনের অপেক্ষায়।',
          orderId: alert.orderId ?? null,
        });
    }
  }

  /** A message in the member's Support chat (they read it later even if offline), and the usual live Support alert. */
  private async toMember(
    userId: string,
    text: string,
    senderId: string | null,
  ) {
    const sender =
      senderId ||
      (
        await this.prisma.user.findFirst({
          where: { role: UserRole.ADMIN },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        })
      )?.id;
    if (!sender) return;
    const { thread, message } = await this.prisma.$transaction(async (tx) => {
      const thread = await tx.supportThread.upsert({
        where: { memberId: userId },
        update: { updatedAt: new Date() },
        create: { memberId: userId },
        select: { id: true },
      });
      const message = await tx.supportMessage.create({
        data: { threadId: thread.id, senderId: sender, text },
        select: { id: true, createdAt: true },
      });
      return { thread, message };
    });
    this.events?.publishToUser(userId, 'supportNotification', {
      threadId: thread.id,
      messageId: message.id,
      fromSupport: true,
      preview: text.slice(0, 120),
      createdAt: message.createdAt,
    });
  }

  private async safely(what: string, run: () => Promise<void>) {
    try {
      await run();
    } catch (error) {
      this.logger.warn(
        `Admin request ${what} not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
