import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AdminRequestAlertsService } from '../admin-requests/admin-request-alerts.service';
import {
  ConfirmationStatus,
  ExtraChargeStatus,
  OrderStatus,
  PaymentMode,
  PaymentStatus,
  Prisma,
  ServiceKind,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ORDER_EVERYONE,
  OrderNotifierService,
} from '../notifications/order-notifier.service';
import {
  commissionFor,
  handleCommissionBalance,
} from '../orders/orders.helpers';
import {
  changeWalletBalance,
  creditOnlineMoney,
} from '../provider-wallet/wallet-ledger';
import { completionStamp } from '../orders/order-view';
import {
  CompleteOrderDto,
  FinishRevisionDto,
  PayOnlineDto,
} from './dto/order-completion.dto';
import { PaymentGateway } from './payment-gateway';
import {
  OPEN_REVISION_STATUSES,
  hasOpenRevision,
} from '../service-revision/revision-window';
import {
  OrderExpenseClaimService,
  approvedClaimData,
} from '../order-expense-claim/order-expense-claim.service';
import { ExpenseItemDto } from '../order-expense-claim/dto/expense-claim.dto';
import { OrderDeliveryService } from '../order-delivery/order-delivery.service';
import { assertDigitalCompletion } from './digital-completion';
import type { Actor } from '../../common/actor';
import { isWorkingPartner } from '../../common/order-party';
import { loadOrderOrThrow } from '../../common/load-order';

/** A Work Complete as the admin approves it: the bill, the cash tip and the parts / costs. */
export type CompletionFigures = {
  bill: number;
  tip: number;
  expenses: ExpenseItemDto[];
};
type Tx = Prisma.TransactionClient;

const ORDER_SELECT = {
  id: true,
  // Digital work is paid online only and is handed over as a link (owner, 2026-12-12).
  serviceKind: true,
  orderStatus: true,
  // A held order is resumed before Work Complete or Revision Done.
  isOnHold: true,
  isPricePending: true,
  totalPrice: true,
  originalPrice: true,
  advancePaid: true,
  dueAmount: true,
  adminCommission: true,
  commissionRate: true,
  providerId: true,
  // Set once the order was first settled; a later settlement only pays for revision extras.
  completedAt: true,
  // isVerified: false until the customer verifies their number by OTP; they cannot pay online until then.
  customer: {
    select: { userId: true, user: { select: { isVerified: true } } },
  },
  provider: { select: { userId: true } },
  technician: { select: { userId: true } },
  paymentAndTip: true,
  revisions: { select: { revisionStatus: true, createdAt: true } },
} satisfies Prisma.OrderSelect;

@Injectable()
export class OrderCompletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PaymentGateway,
    @Optional() private readonly expenses?: OrderExpenseClaimService,
    @Optional() private readonly alerts?: AdminRequestAlertsService,
    @Optional() private readonly notifier?: OrderNotifierService,
    @Optional()
    @Inject(forwardRef(() => OrderDeliveryService))
    private readonly delivery?: OrderDeliveryService,
  ) {}

  /**
   * The parts / costs written in the Work Complete or Revision Done form (there is no later "send costs" any more):
   * checked before the order closes, so a wrong amount stops the action; then saved as a claim for the admin.
   */
  private async withCosts<T>(
    orderId: string,
    rawCosts: ExpenseItemDto[] | undefined,
    actor: Actor,
    close: () => Promise<T>,
  ): Promise<T> {
    const costs = (rawCosts ?? []).filter((item) => item.amount > 0);
    if (costs.length > 0) await this.expenses?.checkAtClose(orderId, costs);
    const result = await close();
    if (costs.length > 0)
      await this.expenses?.addAtClose(orderId, costs, actor);
    return result;
  }

  private loadOrder(orderId: string) {
    return loadOrderOrThrow(this.prisma, orderId, ORDER_SELECT);
  }

  /** Digital orders follow their own completion rules; a Home & Field order answers false and is untouched. */
  private async isDigitalOrder(orderId: string): Promise<boolean> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { serviceKind: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    return order.serviceKind === ServiceKind.DIGITAL;
  }

  /**
   * Provider (or the assigned technician) says the work is done and how the customer will pay.
   * - Cash: nothing closes yet. The bill, the tip and the costs go to an admin as one Work Complete request (like a
   *   hold / cancel); the admin checks them with the customer, may correct them, and approving settles the order
   *   (settleApprovedCompletion). A provider with auto-approval on is approved after an hour.
   * - Online: as before, the customer's Accept & Pay completes the order.
   */
  async complete(orderId: string, dto: CompleteOrderDto, actor: Actor) {
    const isDigital = await this.isDigitalOrder(orderId);
    if (isDigital) assertDigitalCompletion(dto);
    if (dto.paymentMode === 'CASH')
      return this.requestCashCompletion(orderId, dto, actor);
    const result = await this.withCosts(orderId, dto.expenses, actor, () =>
      this.completeWork(orderId, dto, actor),
    );
    // The finished work's link, saved only once the completion itself went through. The customer sees that it
    // arrived but can open it only after paying (order-delivery).
    if (isDigital && dto.deliveryLink) {
      await this.delivery?.recordFromCompletion(
        orderId,
        { link: dto.deliveryLink, note: dto.deliveryNote ?? dto.note },
        actor,
      );
    }
    /*
     * The Work Complete note, in the status history like a cancel's reason. "Waiting for the payment" is only
     * true when the order really is waiting: a fully prepaid order settles inside completeWork and comes back
     * CONFIRMED, so its note must not promise a payment that already happened.
     */
    const stillWaitingForPayment =
      dto.paymentMode === 'ONLINE' &&
      (result as { confirmationStatus?: ConfirmationStatus } | null)
        ?.confirmationStatus !== ConfirmationStatus.CONFIRMED;
    const note = dto.note?.trim();
    if (note) {
      await this.prisma.orderStatusLog.create({
        data: {
          orderId,
          changedById: actor.id,
          changedByRole: actor.role,
          fromStatus: OrderStatus.IN_PROGRESS,
          toStatus: OrderStatus.COMPLETED,
          reason: (stillWaitingForPayment
            ? `${note} (কাস্টমারের অনলাইন পেমেন্টের অপেক্ষায়)`
            : note
          ).slice(0, 500),
        },
      });
    }
    return result;
  }

  /**
   * Digital work (owner, 2026-12-12): handing the link over is the completion request. The link is already saved
   * and nothing else is asked, so the order simply starts waiting for the customer's online payment — and that
   * payment finishes it through the very path a Work Complete uses.
   */
  async requestOnlinePaymentForDelivery(orderId: string, actor: Actor) {
    const order = await this.loadOrder(orderId);
    const isWaiting =
      order.paymentAndTip?.paymentMode === PaymentMode.ONLINE &&
      order.paymentAndTip.confirmationStatus === ConfirmationStatus.PENDING;
    const result = isWaiting
      ? order.paymentAndTip
      : await this.completeWork(
          orderId,
          { paymentMode: 'ONLINE' } as CompleteOrderDto,
          actor,
        );
    /*
     * Nothing is left to pay (the customer paid the bill in advance): there is no payment to wait for, so handing
     * the work over finishes the order there and then. Without this the order stayed Active for ever, with a
     * ৳0 payment card nobody could send (owner, 2026-12-12).
     */
    const fresh = await this.loadOrder(orderId);
    if (
      fresh.orderStatus === OrderStatus.IN_PROGRESS &&
      Number(fresh.dueAmount) <= 0
    ) {
      return this.confirmManualOnlinePayment(orderId, 0);
    }
    return result;
  }

  /**
   * "The bill is already settled, so there is nothing to wait for."
   *
   * A customer may pay the whole bill in advance (order-advance-payment), which leaves the order with ৳0 due.
   * Work Complete then used to put it in "waiting for the customer to pay online" anyway: a ৳0 payment card
   * nobody can send, because a manual bKash payment is at least ৳1 (manual-payment.dto). No office person could
   * ever approve it, so the order stayed Active for ever. Digital orders already close themselves in this case
   * (owner, 2026-12-12); this is the same rule for Home & Field work.
   *
   * One taka still due and none of this applies: the order waits for the customer exactly as before.
   */
  private nothingLeftToPay(order: {
    orderStatus: OrderStatus;
    dueAmount: Prisma.Decimal | number;
  }): boolean {
    return (
      order.orderStatus === OrderStatus.IN_PROGRESS &&
      Number(order.dueAmount) <= 0
    );
  }

  /** What every completion needs, whoever does it (the worker now, or the admin approving it later). */
  private assertCompletable(
    order: Awaited<ReturnType<OrderCompletionService['loadOrder']>>,
  ) {
    if (order.orderStatus !== OrderStatus.IN_PROGRESS) {
      throw new BadRequestException(
        'Only an order that is in progress can be completed',
      );
    }
    if (order.isOnHold)
      throw new ConflictException(
        'The order is on hold: resume it before completing it',
      );
    // A custom order is finished only once the customer has accepted its price.
    if (order.isPricePending)
      throw new BadRequestException(
        'The customer has not accepted a price for this custom order yet',
      );
    // A revision was already paid for: it is finished with finishRevision, never billed again.
    if (hasOpenRevision(order.revisions)) {
      throw new ConflictException(
        'This order is in revision. Mark the revision as done instead.',
      );
    }
    /*
     * Waiting for a payment of ৳0 is not a real wait (nothingLeftToPay): the bill is already paid and no
     * payment can ever arrive, so an order left stuck that way is allowed to be completed. Any order with
     * money still due is refused here exactly as before.
     */
    if (
      order.paymentAndTip?.paymentMode === PaymentMode.ONLINE &&
      !this.nothingLeftToPay(order)
    ) {
      throw new ConflictException(
        'Already waiting for the customer to pay online',
      );
    }
  }

  private assertWorkingOnOrder(
    order: Awaited<ReturnType<OrderCompletionService['loadOrder']>>,
    actor: Actor,
  ) {
    const isWorkingOnOrder = isWorkingPartner(order, actor);
    if (!isWorkingOnOrder)
      throw new ForbiddenException(
        'Only the provider handling this order can complete it',
      );
  }

  /** One request at a time per order: a hold / cancel / Work Complete still waiting stops a new one. */
  private async assertNoWaitingRequest(orderId: string) {
    const waiting = await this.prisma.orderStatusRequest.findFirst({
      where: { orderId, state: 'PENDING' },
      select: { toStatus: true },
    });
    if (!waiting) return;
    throw new ConflictException(
      waiting.toStatus === OrderStatus.COMPLETED
        ? 'Work Complete was already sent and is waiting for an admin'
        : 'An earlier request on this order is still waiting for an admin',
    );
  }

  /** The bill cannot be less than what the customer already paid in the app (that money is not given back here). */
  private assertBill(
    order: { advancePaid: Prisma.Decimal | number },
    bill: number,
  ) {
    if (!(bill >= 0))
      throw new BadRequestException('Write the bill the work was finished for');
    if (bill < Number(order.advancePaid))
      throw new BadRequestException(
        'The bill cannot be less than the advance the customer already paid',
      );
  }

  /** Cash Work Complete: saved for an admin with the bill, tip and costs; the order keeps running until approved. */
  private async requestCashCompletion(
    orderId: string,
    dto: CompleteOrderDto,
    actor: Actor,
  ) {
    const order = await this.loadOrder(orderId);
    this.assertWorkingOnOrder(order, actor);
    this.assertCompletable(order);
    await this.assertNoWaitingRequest(orderId);

    const bill = dto.billAmount ?? Number(order.totalPrice);
    this.assertBill(order, bill);
    const costs = (dto.expenses ?? []).filter((item) => item.amount > 0);
    if (costs.length > 0)
      await this.expenses?.checkAtClose(orderId, costs, bill);
    const tip = dto.tipAmount ?? 0;
    const requester = await this.prisma.user.findUnique({
      where: { id: actor.id },
      select: { name: true },
    });

    const created = await this.prisma.orderStatusRequest.create({
      data: {
        orderId,
        requestedById: actor.id,
        requestedByRole: actor.role,
        requestedByName: requester?.name ?? null,
        toStatus: OrderStatus.COMPLETED,
        onHold: false,
        reason: (dto.note?.trim() || 'কাজ শেষ').slice(0, 500),
        // The cash in hand: the bill less what was paid in the app before.
        customerPaid: true,
        customerPaidAmount: Math.max(0, bill - Number(order.advancePaid)),
        billAmount: bill,
        tipAmount: tip,
        expenseItems:
          costs.length > 0
            ? (costs.map(({ label, amount }) => ({
                label,
                amount,
              })) as Prisma.InputJsonValue)
            : undefined,
      },
    });
    // Admins hear of it at once (popup + red count); best effort, never blocks the request.
    if (created?.id) void this.alerts?.statusRequestCreated(created.id);
    void this.notifier?.notifyOrder(orderId, {
      to: ['COUNSELOR', 'PROVIDER', 'TECHNICIAN'],
      text: `কাজ শেষের অনুরোধ পাঠানো হয়েছে ৳${bill}`,
      body: 'অ্যাডমিনের অনুমোদনের পর অর্ডারটি সম্পন্ন হবে।',
      exceptUserId: actor.id,
    });
    return {
      id: orderId,
      orderStatus: OrderStatus.IN_PROGRESS,
      isAwaitingApproval: true,
    };
  }

  /**
   * An admin (or the hour's auto-approval) approved a cash Work Complete, with the figures as approved. In one step:
   * the bill becomes the approved amount, the commission is the order's percent of (bill - costs) (the cancel rule),
   * it leaves the provider's wallet once (their due), the costs are recorded as an approved claim, the tip is kept,
   * and the order completes. Checked first, so a stale request (order no longer running) changes nothing.
   */
  async settleApprovedCompletion(
    orderId: string,
    figures: CompletionFigures,
    submittedBy: Actor,
    approvedBy: Actor,
  ) {
    const order = await this.loadOrder(orderId);
    this.assertCompletable(order);
    this.assertBill(order, figures.bill);
    const costs = figures.expenses.filter((item) => item.amount > 0);
    if (costs.length > 0)
      await this.expenses?.checkAtClose(orderId, costs, figures.bill);
    const costsTotal = costs.reduce((sum, item) => sum + item.amount, 0);
    const commissionBefore = commissionFor(figures.bill, order.commissionRate);
    const commission = commissionFor(
      Math.max(0, figures.bill - costsTotal),
      order.commissionRate,
    );

    const settled = await this.prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id: orderId },
        data: {
          totalPrice: figures.bill,
          // Kept so that totalPrice = originalPrice + additionalPrice (negative when the bill came out lower).
          additionalPrice: figures.bill - Number(order.originalPrice),
          dueAmount: figures.bill - Number(order.advancePaid),
          adminCommission: commission,
        },
      });
      const fresh = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        select: ORDER_SELECT,
      });
      const payment = await this.finishOrder(tx, fresh, {
        paymentMode: PaymentMode.CASH,
        tipAmount: figures.tip,
      });
      if (costsTotal > 0) {
        await tx.orderExpenseClaim.create({
          data: approvedClaimData({
            orderId,
            items: costs,
            submittedBy,
            isFromTechnician: submittedBy.role === UserRole.TECHNICIAN,
            approvedBy,
            commissionBefore,
            commissionAfter: commission,
          }),
        });
      }
      return payment;
    });
    void this.notifier?.notifyOrder(orderId, {
      to: ORDER_EVERYONE,
      text: `অর্ডার সম্পন্ন হয়েছে ৳${figures.bill}`,
      body:
        figures.tip > 0
          ? `টিপ ৳${figures.tip} সহ হিসাব চূড়ান্ত হয়েছে।`
          : 'হিসাব চূড়ান্ত হয়েছে। রিভিউ দিতে পারেন।',
    });
    return settled;
  }

  private async completeWork(
    orderId: string,
    dto: CompleteOrderDto,
    actor: Actor,
  ) {
    const order = await this.loadOrder(orderId);
    this.assertWorkingOnOrder(order, actor);
    this.assertCompletable(order);
    // A cash Work Complete waiting for an admin is answered there first.
    await this.assertNoWaitingRequest(orderId);

    if (dto.paymentMode === 'ONLINE') {
      this.assertCanPayOnline(order);
      if (dto.tipAmount)
        throw new BadRequestException(
          'An online tip is paid by the customer in the app',
        );
      const waiting = await this.prisma.orderPaymentAndTip.upsert({
        where: { orderId },
        update: {
          paymentMode: PaymentMode.ONLINE,
          confirmationStatus: ConfirmationStatus.PENDING,
        },
        create: {
          orderId,
          paymentMode: PaymentMode.ONLINE,
          confirmationStatus: ConfirmationStatus.PENDING,
        },
      });
      /*
       * Nothing is left to pay, so the order finishes here instead of waiting for a payment that can never
       * come. settleOnline claims the row that was just written and settles the order through the one path
       * every online payment uses, so the money is handled identically: the advance the customer already paid
       * is credited to the provider and the platform's commission is taken. Nothing is charged now.
       */
      if (this.nothingLeftToPay(order)) {
        const settled = await this.settleOnline(order, PaymentMode.BKASH, 0);
        void this.notifier?.notifyOrder(orderId, {
          to: ORDER_EVERYONE,
          text: 'অর্ডারটি সম্পন্ন হয়েছে',
          body: 'পেমেন্ট আগেই করা ছিল, তাই কাজ শেষ হওয়ার সাথে সাথেই অর্ডারটি সম্পন্ন হলো।',
          exceptUserId: actor.id,
        });
        return settled;
      }

      void this.notifier?.notifyOrder(orderId, {
        to: ['CUSTOMER', 'COUNSELOR'],
        text: `কাজ শেষ: পেমেন্ট বাকি ৳${Number(order.dueAmount)}`,
        body: 'অ্যাপ থেকে পেমেন্ট করলে অর্ডারটি সম্পন্ন হবে।',
        exceptUserId: actor.id,
      });
      return waiting;
    }

    // Cash never reaches here: complete() sends it to an admin (requestCashCompletion).
    throw new BadRequestException('Choose how the customer pays');
  }

  /**
   * Provider (or the assigned technician) says the revision (re-touch / re-work) is done, and writes why the
   * order came back (and whether the first job's quality caused it). The warranty covers the service only:
   * parts or a bigger problem found during the revision are billed as extra charges. So:
   * - nothing due: the order goes back to COMPLETED as it was, no new payment and no second commission;
   * - extra charges due, cash: collected on site, the order closes now (commission on the extras only);
   * - extra charges due, online: the customer gets "Accept & Pay"; the order closes when they pay.
   * The warranty still counts from the first completion.
   */
  async finishRevision(orderId: string, dto: FinishRevisionDto, actor: Actor) {
    if (dto.expenses?.some((item) => item.amount > 0)) {
      // The warranty re-work itself is not billed: only parts of extra charges added in the revision are costs.
      const { dueAmount } = await this.loadOrder(orderId);
      if (!(Number(dueAmount) > 0))
        throw new BadRequestException(
          'Costs can be added at Revision Done only for extra charges billed in this revision',
        );
    }
    return this.withCosts(orderId, dto.expenses, actor, () =>
      this.finishRevisionWork(orderId, dto, actor),
    );
  }

  private async finishRevisionWork(
    orderId: string,
    dto: FinishRevisionDto,
    actor: Actor,
  ) {
    const order = await this.loadOrder(orderId);

    const isWorkingOnOrder = isWorkingPartner(order, actor);
    if (!isWorkingOnOrder)
      throw new ForbiddenException(
        'Only the provider handling this order can finish its revision',
      );
    if (
      order.orderStatus !== OrderStatus.IN_PROGRESS ||
      !hasOpenRevision(order.revisions)
    ) {
      throw new BadRequestException('This order has no revision in progress');
    }
    if (order.isOnHold)
      throw new ConflictException(
        'The order is on hold: resume it before finishing the revision',
      );
    if (order.paymentAndTip?.paymentMode === PaymentMode.ONLINE) {
      throw new ConflictException(
        'Already waiting for the customer to pay online',
      );
    }
    // Finishing would leave the customer's answer stuck: the order would no longer be in progress.
    const pendingCharge = await this.prisma.extraChargeRequest.count({
      where: { orderId, status: ExtraChargeStatus.PENDING },
    });
    if (pendingCharge > 0)
      throw new ConflictException(
        'The customer has not answered your extra-charge request yet',
      );

    const isMoneyDue = Number(order.dueAmount) > 0;
    if (isMoneyDue && !dto.paymentMode) {
      throw new BadRequestException(
        'Extra charges were added during this revision; choose how the customer pays',
      );
    }
    if (isMoneyDue && dto.paymentMode === 'ONLINE')
      this.assertCanPayOnline(order);

    const record = {
      completionReason: dto.reason.trim(),
      wasQualityIssue: dto.wasQualityIssue,
    };
    const openRevisions = {
      orderId,
      revisionStatus: { in: [...OPEN_REVISION_STATUSES] },
    };

    if (isMoneyDue && dto.paymentMode === 'ONLINE') {
      // The reason is kept now; the revision closes when the customer pays (payOnline → finishOrder).
      await this.prisma.$transaction(async (tx) => {
        await tx.serviceRevision.updateMany({
          where: openRevisions,
          data: record,
        });
        await tx.orderPaymentAndTip.update({
          where: { orderId },
          data: {
            paymentMode: PaymentMode.ONLINE,
            confirmationStatus: ConfirmationStatus.PENDING,
          },
        });
      });
      void this.notifier?.notifyOrder(orderId, {
        to: ['CUSTOMER', 'COUNSELOR'],
        text: `রিভিশনের কাজ শেষ: পেমেন্ট বাকি ৳${Number(order.dueAmount)}`,
        body: 'অতিরিক্ত খরচের বিল অ্যাপ থেকে পেমেন্ট করুন।',
        exceptUserId: actor.id,
      });
      return { id: orderId, orderStatus: OrderStatus.IN_PROGRESS };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.serviceRevision.updateMany({
        where: openRevisions,
        data: record,
      });
      if (isMoneyDue) {
        // Cash for the extras, collected on site.
        await this.finishOrder(tx, order, {
          paymentMode: PaymentMode.CASH,
          tipAmount: 0,
        });
      } else {
        await tx.serviceRevision.updateMany({
          where: openRevisions,
          data: { revisionStatus: 'COMPLETED', completedAt: new Date() },
        });
        await tx.order.update({
          where: { id: orderId },
          data: { orderStatus: OrderStatus.COMPLETED },
        });
      }
    });
    void this.notifier?.notifyOrder(orderId, {
      to: ORDER_EVERYONE,
      text: 'রিভিশনের কাজ শেষ হয়েছে',
      body: isMoneyDue
        ? `অতিরিক্ত বিল ৳${Number(order.dueAmount)} ক্যাশে নেওয়া হয়েছে।`
        : 'অর্ডারটি আবার সম্পন্ন অবস্থায় আছে।',
      exceptUserId: actor.id,
    });
    return { id: orderId, orderStatus: OrderStatus.COMPLETED };
  }

  /**
   * Online payment is the customer's "Accept & Pay" in the app. A customer who never verified their number by
   * OTP (e.g. an admin placed the order for them by phone) cannot reach it, so the provider takes cash.
   */
  private assertCanPayOnline(order: {
    customer: { user: { isVerified: boolean } };
  }) {
    if (!order.customer.user.isVerified) {
      throw new BadRequestException(
        'This customer has not verified their number by OTP, so they cannot pay online. Take the payment in cash.',
      );
    }
  }

  /**
   * "Is this order still waiting for the customer's online payment?"
   *
   * Normally such an order is IN_PROGRESS with a PENDING online payment row. But an order completed from the
   * admin's status box keeps its bill: the status box sets COMPLETED and takes the commission without ever
   * touching dueAmount, so the bill it leaves behind was unpayable — the customer's "Accept & Pay" was refused
   * here, and so was the office's approval of their bKash send money. It is refused at the source now
   * ("complete means paid", owner 2026-12-13), but the orders already in that state must still be payable.
   *
   * Settling one of those is safe, and takes no second commission: finishOrder reads order.completedAt (which
   * the status box stamped) as "settled once already", so it skips the order's commission, and
   * handleCommissionBalance returns at once on the same flag. The money of this payment reaches the provider
   * and nothing is charged twice.
   *
   * A properly completed order opens nothing new: its payment row is CONFIRMED, so settleOnline's claim of a
   * PENDING row finds nothing and answers "This payment was already made" exactly as before.
   */
  private isWaitingForOnlinePayment(order: {
    orderStatus: OrderStatus;
    paymentAndTip?: { paymentMode: PaymentMode | null } | null;
  }): boolean {
    return (
      order.paymentAndTip?.paymentMode === PaymentMode.ONLINE &&
      (order.orderStatus === OrderStatus.IN_PROGRESS ||
        order.orderStatus === OrderStatus.COMPLETED)
    );
  }

  /** The customer's "Accept & Pay": charge the due amount plus tip, then complete the order. */
  async payOnline(orderId: string, dto: PayOnlineDto, actor: Actor) {
    const order = await this.loadOrder(orderId);

    if (order.customer.userId !== actor.id)
      throw new ForbiddenException('Only the customer of this order can pay');
    if (!this.isWaitingForOnlinePayment(order)) {
      throw new BadRequestException(
        'This order is not waiting for an online payment',
      );
    }

    const tipAmount = dto.tipAmount ?? 0;
    const amount = Number(order.dueAmount) + tipAmount;
    const result = await this.gateway.charge({
      method: dto.method,
      amount,
      orderId,
    });
    if (!result.success)
      throw new BadRequestException('The payment was not completed');

    const paid = await this.settleOnline(order, dto.method, tipAmount);
    this.announceOnlinePayment(orderId, amount, tipAmount, actor.id);
    return paid;
  }

  /**
   * The customer sent the money to the company's bKash by hand and an office person checked it (see the
   * manual-payment module). Everything after the money arrived is exactly what payOnline does; only the gateway
   * charge is replaced by that check, so the order settles and completes the same way.
   */
  async confirmManualOnlinePayment(orderId: string, tipAmount: number) {
    const order = await this.loadOrder(orderId);
    if (!this.isWaitingForOnlinePayment(order)) {
      throw new BadRequestException(
        'This order is not waiting for an online payment',
      );
    }
    const amount = Number(order.dueAmount) + tipAmount;
    const paid = await this.settleOnline(order, PaymentMode.BKASH, tipAmount);
    this.announceOnlinePayment(orderId, amount, tipAmount, null);
    return paid;
  }

  /** Claim the waiting online payment and settle the order. Shared by payOnline and an approved manual payment. */
  private async settleOnline(
    order: Awaited<ReturnType<OrderCompletionService['loadOrder']>>,
    paymentMode: PaymentMode,
    tipAmount: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Claiming the PENDING payment first makes a double tap charge and complete only once.
      const claimed = await tx.orderPaymentAndTip.updateMany({
        where: {
          orderId: order.id,
          paymentMode: PaymentMode.ONLINE,
          confirmationStatus: ConfirmationStatus.PENDING,
        },
        data: { confirmationStatus: ConfirmationStatus.CONFIRMED },
      });
      if (claimed.count === 0)
        throw new ConflictException('This payment was already made');

      return this.finishOrder(tx, order, { paymentMode, tipAmount });
    });
  }

  private announceOnlinePayment(
    orderId: string,
    amount: number,
    tipAmount: number,
    exceptUserId: string | null,
  ) {
    void this.notifier?.notifyOrder(orderId, {
      to: ORDER_EVERYONE,
      text: `পেমেন্ট সম্পন্ন ৳${amount}`,
      body:
        tipAmount > 0
          ? `টিপ ৳${tipAmount} সহ পেমেন্ট হয়েছে। অর্ডারটি সম্পন্ন।`
          : 'অর্ডারটি সম্পন্ন হয়েছে।',
      ...(exceptUserId ? { exceptUserId } : {}),
    });
  }

  /**
   * Settle the bill in full and close the order. The provider's wallet (see wallet-ledger.ts):
   * - the online money of this settlement comes in: an online advance (first settlement only), and for an
   *   online payment the amount paid now plus the tip. Cash and a cash tip stay with the provider;
   * - the platform's commission of this settlement goes out, cash or online.
   * A cash job therefore leaves a due; an online job leaves the provider's share, withdrawable after clearance.
   */
  private async finishOrder(
    tx: Tx,
    order: Awaited<ReturnType<OrderCompletionService['loadOrder']>>,
    settlement: { paymentMode: PaymentMode; tipAmount: number },
  ) {
    const totalPrice = Number(order.totalPrice);
    const isCash = settlement.paymentMode === PaymentMode.CASH;
    // Settled once already: this pays only the extra charges added during a revision. The first
    // settlement's commission, completed-orders count, tip and completion time all stay as they were.
    const isRevisionSettlement = Boolean(order.completedAt);
    const tipTotal =
      (isRevisionSettlement ? Number(order.paymentAndTip?.tipAmount ?? 0) : 0) +
      settlement.tipAmount;

    // Online money in first, then the commission out (both set the negative-balance block on the result).
    const onlineAdvance = isRevisionSettlement
      ? 0
      : await this.onlineAdvanceTotal(tx, order.id);
    const onlineNow = isCash
      ? 0
      : Number(order.dueAmount) + settlement.tipAmount;
    const commission = isRevisionSettlement
      ? await this.revisionExtrasCommission(tx, order)
      : Number(order.adminCommission);
    await creditOnlineMoney(tx, {
      providerId: order.providerId,
      orderId: order.id,
      onlineAmount: onlineAdvance + onlineNow,
      commission,
    });

    if (isRevisionSettlement && commission > 0)
      await changeWalletBalance(tx, order.providerId, -commission);

    await tx.serviceRevision.updateMany({
      where: {
        orderId: order.id,
        revisionStatus: { in: [...OPEN_REVISION_STATUSES] },
      },
      data: { revisionStatus: 'COMPLETED', completedAt: new Date() },
    });

    const payment = await tx.orderPaymentAndTip.upsert({
      where: { orderId: order.id },
      update: {
        paymentMode: settlement.paymentMode,
        serviceAmountPaid: totalPrice,
        tipAmount: tipTotal,
        hasTip: tipTotal > 0,
        confirmationStatus: ConfirmationStatus.CONFIRMED,
        customerConfirmedAt: isCash ? null : new Date(),
      },
      create: {
        orderId: order.id,
        paymentMode: settlement.paymentMode,
        serviceAmountPaid: totalPrice,
        tipAmount: settlement.tipAmount,
        hasTip: settlement.tipAmount > 0,
        confirmationStatus: ConfirmationStatus.CONFIRMED,
      },
    });

    await tx.order.update({
      where: { id: order.id },
      data: {
        orderStatus: OrderStatus.COMPLETED,
        // The 7-day warranty counts from the first completion, never from a revision.
        ...(isRevisionSettlement ? {} : completionStamp(OrderStatus.COMPLETED)),
        advancePaid: totalPrice,
        dueAmount: 0,
        paymentStatus: PaymentStatus.PAID,
      },
    });

    // First settlement: the order's whole commission leaves the wallet and the completed count goes up.
    // Returns at once for a revision settlement (completedAt is set): that commission was handled above.
    await handleCommissionBalance(tx, order, OrderStatus.COMPLETED);

    return payment;
  }

  /** Advance payments are always made online (bKash, Nagad, card), so the platform holds them. */
  private async onlineAdvanceTotal(tx: Tx, orderId: string): Promise<number> {
    const result = await tx.orderAdvancePayment.aggregate({
      where: { orderId },
      _sum: { amount: true },
    });
    return Number(result._sum.amount ?? 0);
  }

  /**
   * The platform's share of the extra charges added during the open revision (the same share applyDecision
   * added to adminCommission). The first job's commission was taken at the first completion.
   */
  private async revisionExtrasCommission(
    tx: Tx,
    order: Awaited<ReturnType<OrderCompletionService['loadOrder']>>,
  ): Promise<number> {
    const revision = order.revisions.find((item) =>
      (OPEN_REVISION_STATUSES as readonly string[]).includes(
        item.revisionStatus,
      ),
    );
    if (!revision) return 0;

    const extras = await tx.extraChargeRequest.findMany({
      where: {
        orderId: order.id,
        status: ExtraChargeStatus.APPROVED,
        createdAt: { gte: revision.createdAt },
      },
      select: { totalAmount: true },
    });
    return extras.reduce(
      (sum, extra) =>
        sum + commissionFor(Number(extra.totalAmount), order.commissionRate),
      0,
    );
  }
}
