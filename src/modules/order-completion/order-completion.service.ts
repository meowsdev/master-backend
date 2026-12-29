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
  SETTLEMENT_SELECT,
  hasSettlement,
  settlementWrite,
} from '../orders/order-payment-and-tip';
import {
  changeWalletBalance,
  creditOnlineMoney,
} from '../partner-wallet/wallet-ledger';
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
import { isStatusStaff } from '../auth/role-policy';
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
  partnerId: true,
  // Set once the order was first settled; a later settlement only pays for revision extras.
  completedAt: true,
  // isVerified: false until the client verifies their number by OTP; they cannot pay online until then.
  client: {
    select: { userId: true, user: { select: { isVerified: true } } },
  },
  partner: { select: { userId: true } },
  specialist: { select: { userId: true } },
  ...SETTLEMENT_SELECT,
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
   * Partner (or the assigned specialist) says the work is done and how the client will pay.
   * - Cash: nothing closes yet. The bill, the tip and the costs go to an admin as one Work Complete request (like a
   *   hold / cancel); the admin checks them with the client, may correct them, and approving settles the order
   *   (settleApprovedCompletion). A partner with auto-approval on is approved after an hour.
   * - Online: as before, the client's Accept & Pay completes the order.
   */
  async complete(orderId: string, dto: CompleteOrderDto, actor: Actor) {
    const isDigital = await this.isDigitalOrder(orderId);
    if (isDigital) assertDigitalCompletion(dto);
    if (dto.paymentMode === 'CASH')
      return isStatusStaff(actor.role)
        ? this.completeCashAsStaff(orderId, dto, actor)
        : this.requestCashCompletion(orderId, dto, actor);
    const result = await this.withCosts(orderId, dto.expenses, actor, () =>
      // Digital work waits for the client to accept it, even when the bill is already paid (owner, 2026-12-29).
      this.completeWork(orderId, dto, actor, isDigital),
    );
    // The finished work's link, saved only once the completion itself went through. The client sees that it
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
            ? `${note} (waiting for the client’s online payment)`
            : note
          ).slice(0, 500),
        },
      });
    }
    return result;
  }

  /**
   * Digital work (owner, 2026-12-12): handing the link over is the completion request. The link is already saved
   * and nothing else is asked, so the order simply starts waiting for the client's online payment — and that
   * payment finishes it through the very path a Work Complete uses.
   */
  async requestOnlinePaymentForDelivery(orderId: string, actor: Actor) {
    const order = await this.loadOrder(orderId);
    const isWaiting =
      order.paymentMode === PaymentMode.ONLINE &&
      order.confirmationStatus === ConfirmationStatus.PENDING;
    /*
     * The order now waits for the client, and nothing closes it by itself (owner, 2026-12-29). With money still
     * due that wait is the payment, as before. With nothing due it is the client's "I have the work": handing
     * the work over used to complete such an order on the spot, so the client never had a say in work they had
     * already paid for. acceptDelivery, or the three-day sweep behind it, closes it now.
     */
    return isWaiting
      ? order
      : this.completeWork(orderId, { paymentMode: 'ONLINE' }, actor, true);
  }

  /**
   * Digital only: the client says the delivered work is good (owner, 2026-12-29). Nothing is charged — this is
   * only for an order whose bill is already settled — so accepting is what completes it, through the very path
   * an online payment of ৳0 took before. An order that still owes money is completed by paying, not here.
   */
  async acceptDelivery(orderId: string, exceptUserId: string | null) {
    const order = await this.loadOrder(orderId);
    if (
      order.orderStatus !== OrderStatus.IN_PROGRESS ||
      order.paymentMode !== PaymentMode.ONLINE ||
      order.confirmationStatus !== ConfirmationStatus.PENDING
    ) {
      throw new BadRequestException(
        'This order is not waiting for the work to be accepted',
      );
    }
    if (Number(order.dueAmount) > 0)
      throw new BadRequestException(
        `৳${Number(order.dueAmount)} is still due: the order completes when the payment is made`,
      );
    const settled = await this.settleOnline(order, PaymentMode.BKASH, 0);
    void this.notifier?.notifyOrder(orderId, {
      to: ORDER_EVERYONE,
      text: 'The client accepted the work',
      body: 'The order is complete.',
      ...(exceptUserId ? { exceptUserId } : {}),
    });
    return settled;
  }

  /**
   * "The bill is already settled, so there is nothing to wait for."
   *
   * A client may pay the whole bill in advance (order-advance-payment), which leaves the order with ৳0 due.
   * Work Complete then used to put it in "waiting for the client to pay online" anyway: a ৳0 payment card
   * nobody can send, because a manual bKash payment is at least ৳1 (manual-payment.dto). No office person could
   * ever approve it, so the order stayed Active for ever. Digital orders already close themselves in this case
   * (owner, 2026-12-12); this is the same rule for Home & Field work.
   *
   * One taka still due and none of this applies: the order waits for the client exactly as before.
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
    // A custom order is finished only once the client has accepted its price.
    if (order.isPricePending)
      throw new BadRequestException(
        'The client has not accepted a price for this custom order yet',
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
      order.paymentMode === PaymentMode.ONLINE &&
      !this.nothingLeftToPay(order)
    ) {
      throw new ConflictException(
        'Already waiting for the client to pay online',
      );
    }
  }

  private assertWorkingOnOrder(
    order: Awaited<ReturnType<OrderCompletionService['loadOrder']>>,
    actor: Actor,
  ) {
    // Staff who may already set any status (an admin, or a counselor the admin allows) finish the work the
    // same way the partner does, so the costs are asked for at the one moment the order closes.
    const isWorkingOnOrder =
      isWorkingPartner(order, actor) || isStatusStaff(actor.role);
    if (!isWorkingOnOrder)
      throw new ForbiddenException(
        'Only the partner handling this order can complete it',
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

  /** The bill cannot be less than what the client already paid in the app (that money is not given back here). */
  private assertBill(
    order: { advancePaid: Prisma.Decimal | number },
    bill: number,
  ) {
    if (!(bill >= 0))
      throw new BadRequestException('Write the bill the work was finished for');
    if (bill < Number(order.advancePaid))
      throw new BadRequestException(
        'The bill cannot be less than the advance the client already paid',
      );
  }

  /** Cash Work Complete: saved for an admin with the bill, tip and costs; the order keeps running until approved. */
  /**
   * Staff finish the work themselves (owner, 2026-12-13): the same Work Complete form the partner fills, but
   * nothing to approve — an admin or counselor IS the approval, so asking them to approve their own request
   * would only leave the costs to be added afterwards. The figures are settled through the very path an
   * approved partner request takes, so the money is worked out in exactly one place.
   */
  private async completeCashAsStaff(
    orderId: string,
    dto: CompleteOrderDto,
    actor: Actor,
  ) {
    const order = await this.loadOrder(orderId);
    this.assertCompletable(order);
    // A partner's Work Complete still waiting is answered there, not stepped over here.
    await this.assertNoWaitingRequest(orderId);

    const settled = await this.settleApprovedCompletion(
      orderId,
      {
        bill: dto.billAmount ?? Number(order.totalPrice),
        tip: dto.tipAmount ?? 0,
        expenses: dto.expenses ?? [],
      },
      actor,
      actor,
    );

    const note = dto.note?.trim();
    if (note) {
      await this.prisma.orderStatusLog.create({
        data: {
          orderId,
          changedById: actor.id,
          changedByRole: actor.role,
          fromStatus: OrderStatus.IN_PROGRESS,
          toStatus: OrderStatus.COMPLETED,
          reason: note.slice(0, 500),
        },
      });
    }
    return settled;
  }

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
        reason: (dto.note?.trim() || 'Work Complete').slice(0, 500),
        // The cash in hand: the bill less what was paid in the app before.
        clientPaid: true,
        clientPaidAmount: Math.max(0, bill - Number(order.advancePaid)),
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
      to: ['COUNSELOR', 'PARTNER', 'SPECIALIST'],
      text: `Work Complete request sent ৳${bill}`,
      body: 'The order completes once an admin approves it.',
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
   * it leaves the partner's wallet once (their due), the costs are recorded as an approved claim, the tip is kept,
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
            isFromSpecialist: submittedBy.role === UserRole.SPECIALIST,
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
      text: `Order completed ৳${figures.bill}`,
      body:
        figures.tip > 0
          ? `The amounts are final, with a ৳${figures.tip} tip.`
          : 'The amounts are final. You can leave a review.',
    });
    return settled;
  }

  private async completeWork(
    orderId: string,
    dto: CompleteOrderDto,
    actor: Actor,
    /** Digital work: the client accepts it (or pays for it) before the order closes, so it never settles here. */
    waitsForAcceptance = false,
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
          'An online tip is paid by the client in the app',
        );
      const waiting = await this.prisma.order.update({
        where: { id: orderId },
        data: settlementWrite(
          {
            paymentMode: PaymentMode.ONLINE,
            confirmationStatus: ConfirmationStatus.PENDING,
          },
          { first: !hasSettlement(order) },
        ),
        select: { id: true, ...SETTLEMENT_SELECT },
      });
      /*
       * Nothing is left to pay, so the order finishes here instead of waiting for a payment that can never
       * come. settleOnline claims the row that was just written and settles the order through the one path
       * every online payment uses, so the money is handled identically: the advance the client already paid
       * is credited to the partner and the platform's commission is taken. Nothing is charged now.
       */
      if (this.nothingLeftToPay(order) && !waitsForAcceptance) {
        const settled = await this.settleOnline(order, PaymentMode.BKASH, 0);
        void this.notifier?.notifyOrder(orderId, {
          to: ORDER_EVERYONE,
          text: 'The order is complete',
          body: 'The payment was already made, so the order completed as soon as the work finished.',
          exceptUserId: actor.id,
        });
        return settled;
      }

      void this.notifier?.notifyOrder(orderId, {
        to: ['CLIENT', 'COUNSELOR'],
        text: `Work finished: payment due ৳${Number(order.dueAmount)}`,
        body: 'The order completes once you pay from the app.',
        exceptUserId: actor.id,
      });
      return waiting;
    }

    // Cash never reaches here: complete() sends it to an admin (requestCashCompletion).
    throw new BadRequestException('Choose how the client pays');
  }

  /**
   * Partner (or the assigned specialist) says the revision (re-touch / re-work) is done, and writes why the
   * order came back (and whether the first job's quality caused it). The warranty covers the service only:
   * parts or a bigger problem found during the revision are billed as extra charges. So:
   * - nothing due: the order goes back to COMPLETED as it was, no new payment and no second commission;
   * - extra charges due, cash: collected on site, the order closes now (commission on the extras only);
   * - extra charges due, online: the client gets "Accept & Pay"; the order closes when they pay.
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
        'Only the partner handling this order can finish its revision',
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
    if (order.paymentMode === PaymentMode.ONLINE) {
      throw new ConflictException(
        'Already waiting for the client to pay online',
      );
    }
    // Finishing would leave the client's answer stuck: the order would no longer be in progress.
    const pendingCharge = await this.prisma.extraChargeRequest.count({
      where: { orderId, status: ExtraChargeStatus.PENDING },
    });
    if (pendingCharge > 0)
      throw new ConflictException(
        'The client has not answered your extra-charge request yet',
      );

    const isMoneyDue = Number(order.dueAmount) > 0;
    if (isMoneyDue && !dto.paymentMode) {
      throw new BadRequestException(
        'Extra charges were added during this revision; choose how the client pays',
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
      // The reason is kept now; the revision closes when the client pays (payOnline → finishOrder).
      await this.prisma.$transaction(async (tx) => {
        await tx.serviceRevision.updateMany({
          where: openRevisions,
          data: record,
        });
        await tx.order.update({
          where: { id: orderId },
          data: settlementWrite(
            {
              paymentMode: PaymentMode.ONLINE,
              confirmationStatus: ConfirmationStatus.PENDING,
            },
            { first: !hasSettlement(order) },
          ),
        });
      });
      void this.notifier?.notifyOrder(orderId, {
        to: ['CLIENT', 'COUNSELOR'],
        text: `Revision work finished: payment due ৳${Number(order.dueAmount)}`,
        body: 'Pay the bill for the extra costs from the app.',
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
      text: 'Revision work finished',
      body: isMoneyDue
        ? `The extra bill of ৳${Number(order.dueAmount)} was taken in cash.`
        : 'The order is complete again.',
      exceptUserId: actor.id,
    });
    return { id: orderId, orderStatus: OrderStatus.COMPLETED };
  }

  /**
   * Online payment is the client's "Accept & Pay" in the app. A client who never verified their number by
   * OTP (e.g. an admin placed the order for them by phone) cannot reach it, so the partner takes cash.
   */
  private assertCanPayOnline(order: {
    client: { user: { isVerified: boolean } };
  }) {
    if (!order.client.user.isVerified) {
      throw new BadRequestException(
        'This client has not verified their number by OTP, so they cannot pay online. Take the payment in cash.',
      );
    }
  }

  /**
   * "Is this order still waiting for the client's online payment?"
   *
   * Normally such an order is IN_PROGRESS with a PENDING online payment row. But an order completed from the
   * admin's status box keeps its bill: the status box sets COMPLETED and takes the commission without ever
   * touching dueAmount, so the bill it leaves behind was unpayable — the client's "Accept & Pay" was refused
   * here, and so was the office's approval of their bKash send money. It is refused at the source now
   * ("complete means paid", owner 2026-12-13), but the orders already in that state must still be payable.
   *
   * Settling one of those is safe, and takes no second commission: finishOrder reads order.completedAt (which
   * the status box stamped) as "settled once already", so it skips the order's commission, and
   * handleCommissionBalance returns at once on the same flag. The money of this payment reaches the partner
   * and nothing is charged twice.
   *
   * A properly completed order opens nothing new: its payment row is CONFIRMED, so settleOnline's claim of a
   * PENDING row finds nothing and answers "This payment was already made" exactly as before.
   */
  private isWaitingForOnlinePayment(order: {
    orderStatus: OrderStatus;
    paymentMode: PaymentMode | null;
  }): boolean {
    return (
      order.paymentMode === PaymentMode.ONLINE &&
      (order.orderStatus === OrderStatus.IN_PROGRESS ||
        order.orderStatus === OrderStatus.COMPLETED)
    );
  }

  /** The client's "Accept & Pay": charge the due amount plus tip, then complete the order. */
  async payOnline(orderId: string, dto: PayOnlineDto, actor: Actor) {
    const order = await this.loadOrder(orderId);

    if (order.client.userId !== actor.id)
      throw new ForbiddenException('Only the client of this order can pay');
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
   * The client sent the money to the company's bKash by hand and an office person checked it (see the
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
      /*
       * Claiming the PENDING payment first makes a double tap charge and complete only once. The claim is one
       * conditional UPDATE whose row count decides: the second tap matches no row, because the first already
       * moved the order off PENDING, so it is refused instead of charging again. The settlement columns live on
       * Order now, so the claim updates the order row itself — the same single statement, the same guarantee.
       */
      const claimed = await tx.order.updateMany({
        where: {
          id: order.id,
          paymentMode: PaymentMode.ONLINE,
          confirmationStatus: ConfirmationStatus.PENDING,
        },
        data: settlementWrite({
          confirmationStatus: ConfirmationStatus.CONFIRMED,
        }),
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
      text: `Payment complete ৳${amount}`,
      body:
        tipAmount > 0
          ? `Paid, with a ৳${tipAmount} tip. The order is complete.`
          : 'The order is complete.',
      ...(exceptUserId ? { exceptUserId } : {}),
    });
  }

  /**
   * Settle the bill in full and close the order. The partner's wallet (see wallet-ledger.ts):
   * - the online money of this settlement comes in: an online advance (first settlement only), and for an
   *   online payment the amount paid now plus the tip. Cash and a cash tip stay with the partner;
   * - the platform's commission of this settlement goes out, cash or online.
   * A cash job therefore leaves a due; an online job leaves the partner's share, withdrawable after clearance.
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
      (isRevisionSettlement ? Number(order.tipAmount ?? 0) : 0) +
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
      partnerId: order.partnerId,
      orderId: order.id,
      onlineAmount: onlineAdvance + onlineNow,
      commission,
    });

    if (isRevisionSettlement && commission > 0)
      await changeWalletBalance(tx, order.partnerId, -commission);

    await tx.serviceRevision.updateMany({
      where: {
        orderId: order.id,
        revisionStatus: { in: [...OPEN_REVISION_STATUSES] },
      },
      data: { revisionStatus: 'COMPLETED', completedAt: new Date() },
    });

    /*
     * The settlement and the order's own closing columns are written together now that both live on Order:
     * one UPDATE instead of an upsert on a second table plus this one. On a first settlement `tipTotal` is
     * just `settlement.tipAmount`, which is what the row used to be created with, so the figures are the same.
     */
    const payment = await tx.order.update({
      where: { id: order.id },
      data: {
        ...settlementWrite(
          {
            paymentMode: settlement.paymentMode,
            serviceAmountPaid: totalPrice,
            tipAmount: tipTotal,
            hasTip: tipTotal > 0,
            confirmationStatus: ConfirmationStatus.CONFIRMED,
            clientConfirmedAt: isCash ? null : new Date(),
          },
          { first: !hasSettlement(order) },
        ),
        orderStatus: OrderStatus.COMPLETED,
        // The 7-day warranty counts from the first completion, never from a revision.
        ...(isRevisionSettlement ? {} : completionStamp(OrderStatus.COMPLETED)),
        advancePaid: totalPrice,
        dueAmount: 0,
        paymentStatus: PaymentStatus.PAID,
      },
      select: { id: true, ...SETTLEMENT_SELECT },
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
