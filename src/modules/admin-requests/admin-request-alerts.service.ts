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
import { DUE_CASH_STATUS } from '../partner-wallet/due-cash.service';
import { AWAITING_DECISION } from '../order-expense-claim/order-expense-claim.service';

/** Who asks for the counts or the list. Without one (old callers), everything is counted, as for an admin. */
export interface RequestViewer {
  id: string;
  role: UserRole | string;
}

/** The kinds of request an admin answers, each with its own count and list. */
export type AdminRequestKind =
  'STATUS' | 'WITHDRAWAL' | 'EXPENSE' | 'MANUAL_PAYMENT';

/** Socket event to every admin: a new request came in (popup + counts), or one was answered (counts only). */
export const ADMIN_REQUEST_EVENT = 'adminRequest';

export interface AdminRequestAlert {
  kind: AdminRequestKind;
  action: 'CREATED' | 'ANSWERED';
  /** The request (status request, withdrawal or expense claim). */
  id: string;
  /** The order it belongs to (status and expense requests). */
  orderId?: string | null;
  /** One short line for the popup, e.g. "Work Complete · #A1B2C3 · Provaider". */
  text?: string;
}

/** The first words of an admin's bell line, by the kind of request. */
const ADMIN_REQUEST_TITLE: Record<AdminRequestKind, string> = {
  STATUS: 'New request',
  WITHDRAWAL: 'New withdrawal request',
  EXPENSE: 'New expense request',
  MANUAL_PAYMENT: 'New bKash payment',
};

const taka = (amount: number) => `৳${amount.toLocaleString('en-US')}`;

/** What a waiting bKash payment is for, in the approvals list. */
const MANUAL_PAYMENT_REASON: Record<string, string> = {
  ORDER_COMPLETION: 'bKash payment (bill)',
  ORDER_ADVANCE: 'bKash payment (advance / due)',
  PARTNER_DUE: 'bKash payment (due)',
};

const statusKindLabel = (request: {
  toStatus: OrderStatus | null;
  onHold: boolean;
}) =>
  request.toStatus === OrderStatus.COMPLETED
    ? 'Work Complete'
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

  // ---- Counts and the list (the admin's "Approvals" tab) ----

  /**
   * Cash a partner paid for their due (owner, 2026-12-09): an admin sees every waiting one, a counselor only those
   * sent to them (the counselor of the partner's latest cash order).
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
    const [statusRows, withdrawals, expenses, dueCash, manualPayments] =
      await Promise.all([
        this.prisma.orderStatusRequest.findMany({
          where: { state: 'PENDING' },
          select: { toStatus: true, onHold: true },
        }),
        this.prisma.withdrawalRequest.count({
          where: { status: WithdrawalStatus.PENDING },
        }),
        this.prisma.orderExpenseClaim.count({
          where: { status: { in: AWAITING_DECISION } },
        }),
        this.prisma.dueCashPayment.count({ where: this.dueCashWhere(viewer) }),
        // bKash send money waiting to be checked (owner, 2026-12-11); every office person sees all of them.
        this.prisma.manualPayment.count({ where: { status: 'PENDING' } }),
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
      manualPayments,
      approvals: status.total + expenses + dueCash + manualPayments,
    };
  }

  /** Every waiting Work Complete / Hold / Cancel request and every cost claim waiting for an admin, oldest first. */
  async pendingList(viewer?: RequestViewer) {
    const orderSelect = {
      id: true,
      referenceCode: true,
      service: { select: { name: true } },
    } as const;
    const [requests, claims, cashPayments, bkashPayments] = await Promise.all([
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
          clientPaidAmount: true,
          createdAt: true,
          order: { select: orderSelect },
        },
      }),
      this.prisma.orderExpenseClaim.findMany({
        where: { status: { in: AWAITING_DECISION } },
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
          partner: {
            select: {
              userId: true,
              companyName: true,
              user: { select: { name: true } },
            },
          },
          order: { select: orderSelect },
        },
      }),
      // bKash send money, with its proof, so it is checked right in this list.
      this.prisma.manualPayment.findMany({
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'asc' },
        take: 200,
        select: {
          id: true,
          purpose: true,
          orderId: true,
          amount: true,
          tipAmount: true,
          senderNumber: true,
          transactionId: true,
          screenshotUrl: true,
          note: true,
          createdAt: true,
          payer: { select: { id: true, name: true, role: true } },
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
            : request.clientPaidAmount !== null
              ? Number(request.clientPaidAmount)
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
        reason: 'Expense approved',
        amount: Number(claim.claimedTotal),
        createdAt: claim.createdAt,
      })),
      // Answered right in the list ("Money received" / "Not received"); the order is the partner's latest cash order, if any.
      ...cashPayments.map((payment) => ({
        id: payment.id,
        type: 'DUE_CASH',
        orderId: payment.orderId,
        referenceCode: payment.order?.referenceCode ?? null,
        serviceName: payment.order?.service?.name ?? null,
        requestedByName:
          payment.partner.companyName || payment.partner.user.name,
        requestedByRole: 'PARTNER',
        reason: 'Cash deposit (due)',
        amount: Number(payment.amount),
        createdAt: payment.createdAt,
        partnerUserId: payment.partner.userId,
      })),
      // Answered right in the list ("Money received" / "Not received"), after the screenshot and TrxID are checked.
      ...bkashPayments.map((payment) => ({
        id: payment.id,
        type: 'MANUAL_PAYMENT',
        orderId: payment.orderId,
        referenceCode: payment.order?.referenceCode ?? null,
        serviceName: payment.order?.service?.name ?? null,
        requestedByName: payment.payer.name,
        requestedByRole: payment.payer.role,
        reason: MANUAL_PAYMENT_REASON[payment.purpose] ?? 'bKash payment',
        amount: Number(payment.amount) + Number(payment.tipAmount),
        createdAt: payment.createdAt,
        payerUserId: payment.payer.id,
        senderNumber: payment.senderNumber,
        transactionId: payment.transactionId,
        screenshotUrl: payment.screenshotUrl,
        payerNote: payment.note,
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
          partner: {
            select: { companyName: true, user: { select: { name: true } } },
          },
        },
      });
      if (!withdrawal) return;
      const name =
        withdrawal.partner.companyName || withdrawal.partner.user.name;
      const text = ['Withdrawal', taka(Number(withdrawal.amount)), name]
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
      // Costs reach the office and the partner at the same time (owner, 2026-12-17).
      if (!claim || !AWAITING_DECISION.includes(claim.status)) return;
      const text = [
        'Expense',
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

  /** A bKash send money came in with its proof: the office sees a popup and the count. */
  async manualPaymentCreated(paymentId: string) {
    await this.safely('manual payment alert', async () => {
      const payment = await this.prisma.manualPayment.findUnique({
        where: { id: paymentId },
        select: {
          orderId: true,
          amount: true,
          tipAmount: true,
          transactionId: true,
          payer: { select: { name: true } },
          order: { select: { referenceCode: true } },
        },
      });
      if (!payment) return;
      const text = [
        'bKash',
        taka(Number(payment.amount) + Number(payment.tipAmount)),
        payment.order ? `#${payment.order.referenceCode}` : null,
        payment.payer.name,
      ]
        .filter(Boolean)
        .join(' · ');
      await this.toAdmins({
        kind: 'MANUAL_PAYMENT',
        action: 'CREATED',
        id: paymentId,
        orderId: payment.orderId,
        text,
      });
    });
  }

  /** A bKash payment was approved or rejected: the office counts refresh. */
  async manualPaymentAnswered(paymentId: string) {
    await this.safely('manual payment answered', () =>
      this.toAdmins({
        kind: 'MANUAL_PAYMENT',
        action: 'ANSWERED',
        id: paymentId,
      }),
    );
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
      const head = `Order #${request.order.referenceCode}: your "${label}" request was ${isApproved ? 'approved' : 'rejected'}.`;
      const note = request.decisionNote?.trim();
      // The bell, not the Support chat (owner, 2026-12-10): Support stays a real conversation.
      await this.notifications.notify({
        userId: request.requestedById,
        type: 'STATUS_REQUEST',
        title: head,
        body: note ? `${isApproved ? 'Note' : 'Reason'}: ${note}` : null,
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
          partner: { select: { userId: true } },
        },
      });
      if (!withdrawal || withdrawal.status === WithdrawalStatus.PENDING) return;
      const amount = taka(Number(withdrawal.amount));
      let text: string;
      if (withdrawal.status === WithdrawalStatus.PAID) {
        text = `Your ${amount} withdrawal has been sent.${withdrawal.transactionRef ? `\nTrxID: ${withdrawal.transactionRef}` : ''}${withdrawal.reviewNote ? `\nNote: ${withdrawal.reviewNote}` : ''}`;
      } else if (withdrawal.status === WithdrawalStatus.REJECTED) {
        text = `Your ${amount} withdrawal request was rejected. The money is back in your balance.${withdrawal.reviewNote ? `\nReason: ${withdrawal.reviewNote}` : ''}`;
      } else {
        // Taken back by the partner: nothing to tell them.
        await this.toAdmins({
          kind: 'WITHDRAWAL',
          action: 'ANSWERED',
          id: withdrawalId,
        });
        return;
      }
      await this.toMember(withdrawal.partner.userId, text, deciderId);
      this.events?.publishToUser(
        withdrawal.partner.userId,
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
          type:
            alert.kind === 'WITHDRAWAL'
              ? 'WITHDRAWAL'
              : alert.kind === 'MANUAL_PAYMENT'
                ? 'PAYMENT'
                : 'STATUS_REQUEST',
          title: `${ADMIN_REQUEST_TITLE[alert.kind]}: ${alert.text}`,
          body: alert.orderId
            ? 'Waiting for approval. Tap here to see it.'
            : 'Waiting for approval.',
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
