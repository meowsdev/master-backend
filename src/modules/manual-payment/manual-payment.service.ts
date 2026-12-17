import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  ConfirmationStatus,
  OrderStatus,
  PaymentMode,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { advanceProblem } from '../order-advance-payment/advance-rules';
import { readAdvanceLimits } from '../order-confirm-flow/order-confirm-flow.service';
import { isOrderStaff } from '../auth/role-policy';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminRequestAlertsService } from '../admin-requests/admin-request-alerts.service';
import { OrderAdvancePaymentService } from '../order-advance-payment/order-advance-payment.service';
import { OrderCompletionService } from '../order-completion/order-completion.service';
import { PartnerWalletService } from '../partner-wallet/partner-wallet.service';
import {
  ManualPaymentPurpose,
  SubmitManualPaymentDto,
} from './dto/manual-payment.dto';
import type { Actor } from '../../common/actor';

/** The number shown while no settings row exists yet (the same default the migration writes). */
export const DEFAULT_BKASH_NUMBER = '01844909222';
const SETTINGS_ID = 'default';

export const MANUAL_PAYMENT_STATUS = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
} as const;


const taka = (amount: number) => `৳${amount.toLocaleString('en-US')}`;

/**
 * bKash Personal "send money", by hand (owner, 2026-12-11). There is no payment gateway yet, so every online
 * payment works like this: the app shows the company's bKash number, the payer sends the money there and gives
 * the TrxID and a screenshot, and an office person checks the bKash account and approves it. The real payment
 * (completing the order, taking an advance off the due, clearing a partner's due) runs only on approval, through
 * the very same services an online payment used, so nothing downstream changes.
 *
 * Cash never comes here: it keeps its own path, untouched.
 */
@Injectable()
export class ManualPaymentService {
  private readonly logger = new Logger(ManualPaymentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly completion: OrderCompletionService,
    private readonly advance: OrderAdvancePaymentService,
    private readonly wallet: PartnerWalletService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly alerts?: AdminRequestAlertsService,
  ) {}

  /** The company's bKash Personal number, shown to anyone who is about to pay. */
  async bkashNumber(): Promise<{ bkashNumber: string }> {
    const row = await this.prisma.platformSetting.findUnique({
      where: { id: SETTINGS_ID },
      select: { bkashNumber: true },
    });
    return { bkashNumber: row?.bkashNumber?.trim() || DEFAULT_BKASH_NUMBER };
  }

  /** ADMIN: change the number every payer is told to send money to. */
  async setBkashNumber(bkashNumber: string, adminId: string) {
    const number = bkashNumber.trim();
    if (!/^01\d{9}$/.test(number)) {
      throw new BadRequestException(
        'The bKash number must be 11 digits (starting with 01)',
      );
    }
    await this.prisma.platformSetting.upsert({
      where: { id: SETTINGS_ID },
      update: { bkashNumber: number, updatedById: adminId },
      create: { id: SETTINGS_ID, bkashNumber: number, updatedById: adminId },
    });
    return { bkashNumber: number };
  }

  // ---- The payer's side ----

  /** The payer sends the proof. Nothing moves yet: it waits for the office to check the bKash account. */
  async submit(dto: SubmitManualPaymentDto, actor: Actor) {
    const tipAmount =
      dto.purpose === 'ORDER_COMPLETION' ? (dto.tipAmount ?? 0) : 0;
    await this.assertPayable(dto, actor);

    const alreadyWaiting = await this.prisma.manualPayment.count({
      where: {
        status: MANUAL_PAYMENT_STATUS.PENDING,
        payerId: actor.id,
        purpose: dto.purpose,
        ...(dto.orderId ? { orderId: dto.orderId } : { orderId: null }),
      },
    });
    if (alreadyWaiting > 0) {
      throw new ConflictException(
        'One of your payments is still being checked. Please wait for its answer.',
      );
    }

    const duplicate = await this.prisma.manualPayment.findUnique({
      where: { transactionId: dto.transactionId.trim() },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException(
        'This transaction ID has already been used.',
      );
    }

    const created = await this.prisma.manualPayment.create({
      data: {
        purpose: dto.purpose,
        status: MANUAL_PAYMENT_STATUS.PENDING,
        payerId: actor.id,
        orderId: dto.orderId ?? null,
        amount: dto.amount,
        tipAmount,
        senderNumber: dto.senderNumber.trim(),
        transactionId: dto.transactionId.trim(),
        screenshotUrl: dto.screenshotUrl.trim(),
        note: dto.note?.trim() || null,
      },
      select: { id: true, status: true, createdAt: true },
    });
    void this.alerts?.manualPaymentCreated(created.id);
    return created;
  }

  /** What this person has sent and where it stands, newest first (the app shows "Being checked"). */
  mine(userId: string, orderId?: string) {
    return this.prisma.manualPayment.findMany({
      where: { payerId: userId, ...(orderId ? { orderId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        purpose: true,
        status: true,
        orderId: true,
        amount: true,
        tipAmount: true,
        transactionId: true,
        screenshotUrl: true,
        reviewNote: true,
        createdAt: true,
        reviewedAt: true,
      },
    });
  }

  /** Nothing may be sent for an order (or a due) that is not actually waiting for this money. */
  private async assertPayable(dto: SubmitManualPaymentDto, actor: Actor) {
    if (dto.purpose === 'PARTNER_DUE') {
      const partner = await this.prisma.partnerProfile.findUnique({
        where: { userId: actor.id },
        select: { walletBalance: true },
      });
      if (!partner) throw new NotFoundException('Partner profile not found');
      const due =
        Number(partner.walletBalance) < 0
          ? -Number(partner.walletBalance)
          : 0;
      if (due <= 0) throw new BadRequestException('You have no due.');
      if (dto.amount > due)
        throw new BadRequestException(
          `The due is ${taka(due)}, you cannot send more than that.`,
        );
      return;
    }

    if (!dto.orderId)
      throw new BadRequestException('Which order is this payment for?');
    const order = await this.prisma.order.findUnique({
      where: { id: dto.orderId },
      select: {
        orderStatus: true,
        isOnHold: true,
        isPricePending: true,
        dueAmount: true,
        client: { select: { userId: true } },
        paymentAndTip: {
          select: { paymentMode: true, confirmationStatus: true },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.client.userId !== actor.id)
      throw new ForbiddenException('Only the client of this order can pay');

    const due = Number(order.dueAmount);
    if (dto.purpose === 'ORDER_COMPLETION') {
      /*
       * An order completed from the admin's status box keeps its bill (it sets COMPLETED without touching
       * dueAmount), so the client's bKash send money for it has to be accepted here too — otherwise that
       * bill can never be paid. It is refused at the source now ("complete means paid", owner 2026-12-13);
       * this is for the orders already in that state. A properly completed order owes 0 and a manual payment
       * is at least ৳1, so nothing new becomes payable. See isWaitingForOnlinePayment in order-completion.
       */
      const isWaiting =
        (order.orderStatus === OrderStatus.IN_PROGRESS ||
          (order.orderStatus === OrderStatus.COMPLETED && due > 0)) &&
        order.paymentAndTip?.paymentMode === PaymentMode.ONLINE &&
        order.paymentAndTip?.confirmationStatus === ConfirmationStatus.PENDING;
      if (!isWaiting)
        throw new BadRequestException(
          'This order is not waiting for an online payment',
        );
      if (dto.amount !== due)
        throw new BadRequestException(`The bill of ${taka(due)} has to be sent in full.`);
      return;
    }

    // The same rule as an online advance (advance-rules.ts): payable from the moment the order is confirmed,
    // never on one still waiting for a partner to be arranged, and an order with no price yet has the admin's limit.
    const problem = advanceProblem(
      { orderStatus: order.orderStatus, isOnHold: order.isOnHold, isPricePending: order.isPricePending, dueAmount: due },
      dto.amount,
      await readAdvanceLimits(this.prisma),
    );
    if (problem) throw new BadRequestException(problem);
  }

  /**
   * Who took the money on this order (owner, 2026-12-12). Office information: the client and the partner never
   * see it, every office role does.
   * - online: the staff member who checked the bKash send money and approved it;
   * - cash: the staff member who approved the cash Work Complete (or a cancel the client had paid cash on).
   */
  async receipts(orderId: string, actor: Actor) {
    if (!isOrderStaff(actor.role)) {
      throw new ForbiddenException(
        'Only office staff can see who took the payment',
      );
    }
    const [online, decided] = await Promise.all([
      this.prisma.manualPayment.findMany({
        where: { orderId, status: MANUAL_PAYMENT_STATUS.APPROVED },
        orderBy: { reviewedAt: 'asc' },
        select: {
          id: true,
          amount: true,
          tipAmount: true,
          transactionId: true,
          reviewedAt: true,
          reviewedById: true,
        },
      }),
      this.prisma.orderStatusRequest.findMany({
        where: {
          orderId,
          state: 'APPROVED',
          OR: [{ toStatus: OrderStatus.COMPLETED }, { clientPaid: true }],
        },
        orderBy: { decidedAt: 'asc' },
        select: {
          id: true,
          toStatus: true,
          billAmount: true,
          tipAmount: true,
          clientPaidAmount: true,
          decidedById: true,
          decidedByName: true,
          decidedAt: true,
        },
      }),
    ]);

    const staffIds = [
      ...online.map((row) => row.reviewedById),
      ...decided.map((row) => row.decidedById),
    ].filter((id): id is string => Boolean(id));
    const staff = staffIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: staffIds } },
          select: { id: true, name: true, mobileNumber: true, role: true },
        })
      : [];
    const byId = new Map(staff.map((person) => [person.id, person]));
    const asPerson = (id: string | null, fallbackName?: string | null) => {
      const person = id ? byId.get(id) : undefined;
      if (!person) return fallbackName ? { name: fallbackName, phone: null, role: null } : null;
      return {
        name: person.name ?? fallbackName ?? null,
        phone: person.mobileNumber,
        role: person.role,
      };
    };

    return [
      ...online.map((row) => ({
        id: row.id,
        method: 'ONLINE' as const,
        amount: Number(row.amount),
        tipAmount: Number(row.tipAmount),
        transactionId: row.transactionId,
        confirmedAt: row.reviewedAt,
        confirmedBy: asPerson(row.reviewedById),
      })),
      ...decided.map((row) => ({
        id: row.id,
        method: 'CASH' as const,
        amount: Number(
          row.toStatus === OrderStatus.COMPLETED
            ? (row.billAmount ?? row.clientPaidAmount ?? 0)
            : (row.clientPaidAmount ?? 0),
        ),
        tipAmount: Number(row.tipAmount ?? 0),
        transactionId: null,
        confirmedAt: row.decidedAt,
        confirmedBy: asPerson(row.decidedById, row.decidedByName),
      })),
    ].sort(
      (first, second) =>
        (first.confirmedAt?.getTime() ?? 0) - (second.confirmedAt?.getTime() ?? 0),
    );
  }

  // ---- The office's side ----

  /** Everything waiting to be checked, oldest first; or one status's worth. */
  list(status: string = MANUAL_PAYMENT_STATUS.PENDING) {
    return this.prisma.manualPayment.findMany({
      where: { status },
      orderBy: { createdAt: 'asc' },
      take: 200,
      select: {
        id: true,
        purpose: true,
        status: true,
        orderId: true,
        amount: true,
        tipAmount: true,
        senderNumber: true,
        transactionId: true,
        screenshotUrl: true,
        note: true,
        reviewNote: true,
        createdAt: true,
        reviewedAt: true,
        payer: {
          select: { id: true, name: true, role: true, profilePhoto: true },
        },
        order: {
          select: {
            id: true,
            referenceCode: true,
            service: { select: { name: true } },
          },
        },
      },
    });
  }

  /**
   * The office saw the money in the bKash account. The row is claimed first, so two people clicking at once can
   * never pay twice; if the payment itself then fails, the row goes back to waiting and the error is shown.
   */
  async approve(id: string, actor: Actor) {
    const payment = await this.claim(
      id,
      MANUAL_PAYMENT_STATUS.APPROVED,
      actor,
      null,
    );
    try {
      await this.runPayment(payment);
    } catch (error) {
      await this.prisma.manualPayment.updateMany({
        where: { id, status: MANUAL_PAYMENT_STATUS.APPROVED },
        data: {
          status: MANUAL_PAYMENT_STATUS.PENDING,
          reviewedById: null,
          reviewedAt: null,
        },
      });
      throw error;
    }
    void this.tell(
      payment.payerId,
      payment.orderId,
      'Payment accepted',
      `${taka(Number(payment.amount) + Number(payment.tipAmount))} received (TrxID ${payment.transactionId}).`,
    );
    void this.alerts?.manualPaymentAnswered(id);
    return { id, status: MANUAL_PAYMENT_STATUS.APPROVED };
  }

  /** The money was not found, or the proof was wrong. Nothing moves; the payer is told why. */
  async reject(id: string, reviewNote: string | undefined, actor: Actor) {
    const payment = await this.claim(
      id,
      MANUAL_PAYMENT_STATUS.REJECTED,
      actor,
      reviewNote?.trim() || null,
    );
    void this.tell(
      payment.payerId,
      payment.orderId,
      'Payment could not be accepted',
      reviewNote?.trim()
        ? `Reason: ${reviewNote.trim()}`
        : 'No money was found for this transaction. Please contact the office.',
    );
    void this.alerts?.manualPaymentAnswered(id);
    return { id, status: MANUAL_PAYMENT_STATUS.REJECTED };
  }

  /** Takes a waiting payment for this reviewer. Only one review ever wins. */
  private async claim(
    id: string,
    status: string,
    actor: Actor,
    reviewNote: string | null,
  ) {
    const payment = await this.prisma.manualPayment.findUnique({
      where: { id },
      select: {
        id: true,
        purpose: true,
        status: true,
        payerId: true,
        orderId: true,
        amount: true,
        tipAmount: true,
        transactionId: true,
      },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.status !== MANUAL_PAYMENT_STATUS.PENDING)
      throw new ConflictException('This payment has already been answered.');

    const claimed = await this.prisma.manualPayment.updateMany({
      where: { id, status: MANUAL_PAYMENT_STATUS.PENDING },
      data: {
        status,
        reviewNote,
        reviewedById: actor.id,
        reviewedAt: new Date(),
      },
    });
    if (claimed.count === 0)
      throw new ConflictException('This payment has already been answered.');
    return payment;
  }

  /** The real payment, run through the very same service an online payment used. */
  private async runPayment(payment: {
    purpose: string;
    payerId: string;
    orderId: string | null;
    amount: unknown;
    tipAmount: unknown;
    transactionId: string;
  }) {
    const amount = Number(payment.amount);
    const purpose = payment.purpose as ManualPaymentPurpose;
    if (purpose === 'PARTNER_DUE') {
      await this.wallet.confirmManualDue(payment.payerId, amount);
      return;
    }
    if (!payment.orderId)
      throw new BadRequestException('This payment has no order');
    if (purpose === 'ORDER_COMPLETION') {
      await this.completion.confirmManualOnlinePayment(
        payment.orderId,
        Number(payment.tipAmount),
      );
      return;
    }
    await this.advance.confirmManualAdvance(
      payment.orderId,
      amount,
      payment.transactionId,
    );
  }

  /** The payer's bell. Best effort: a failure here never undoes a payment that was already made. */
  private async tell(
    userId: string,
    orderId: string | null,
    title: string,
    body: string,
  ) {
    try {
      await this.notifications?.notify({
        userId,
        type: 'PAYMENT',
        title,
        body,
        orderId,
      });
    } catch (error) {
      this.logger.warn(
        `Manual payment notice not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
