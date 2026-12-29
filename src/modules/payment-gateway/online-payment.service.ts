import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMode,
  Prisma,
  QuoteStatus,
  ServiceKind,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderAdvancePaymentService } from '../order-advance-payment/order-advance-payment.service';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { advanceProblem } from '../order-advance-payment/advance-rules';
import { readAdvanceLimits } from '../order-confirm-flow/order-confirm-flow.service';
import { sslcommerzAddressWarnings } from './sslcommerz.config';
import {
  DIGITAL_CHECKOUT,
  DigitalCheckoutService,
} from '../digital-checkout/digital-checkout.service';
import { DigitalCheckoutDto } from '../digital-checkout/dto/digital-checkout.dto';
import { OrderQuoteService } from '../order-quote/order-quote.service';
import { SslcommerzClient } from './sslcommerz.client';

/** The states one attempt goes through. A row only ever leaves INITIATED once. */
const INITIATED = 'INITIATED';
const PAID = 'PAID';

/** The purpose written on an "Accept & Pay": the money accepts a digital order's price. */
export const QUOTE_ACCEPT = 'QUOTE_ACCEPT';

/** A price can still be answered while the order is open. */
const QUOTE_PAYABLE_STATUSES: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PROGRESS,
];

/** The gateway says what was paid with; the order's receipt keeps one of our own methods. */
function methodOf(cardType: string | null): PaymentMode {
  const text = (cardType ?? '').toUpperCase();
  if (text.includes('BKASH')) return PaymentMode.BKASH;
  if (text.includes('NAGAD')) return PaymentMode.NAGAD;
  if (text.includes('BANK') && !text.includes('DUTCH')) return PaymentMode.BANK;
  return PaymentMode.CARD;
}

/*
 * Paying an order online, through the gateway (owner, 2026-12-17). The office's bKash send money stays exactly as
 * it is: this is a second way to pay, not a replacement.
 *
 * How one payment goes:
 *  1. start(): the order is checked by the very same rule as every other payment (advance-rules: an order nobody
 *     has been found for is never payable), a row is written as INITIATED, and the gateway opens a page.
 *  2. The client pays on the gateway's page and is sent back to the app.
 *  3. settle(): the gateway's validation call is asked whether the money really arrived, and only then is the row
 *     marked PAID and the money taken off the order's due. Coming back on the success address is not proof.
 *
 * It is safe to call settle() more than once (the gateway calls its IPN and the browser comes back as well):
 * the first one does the work, the rest find the row already PAID and change nothing.
 */
@Injectable()
export class OnlinePaymentService implements OnModuleInit {
  private readonly logger = new Logger(OnlinePaymentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sslcommerz: SslcommerzClient,
    private readonly advance: OrderAdvancePaymentService,
    private readonly checkout: DigitalCheckoutService,
    private readonly quotes: OrderQuoteService,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /** Said once at start-up, so a wrong address is found before a client meets it, not after. */
  onModuleInit() {
    const config = this.sslcommerz.config();
    if (!config) {
      this.logger.log(
        'Online payment is off (no SSLCZ_STORE_ID / SSLCZ_STORE_PASSWD): bKash send money only.',
      );
      return;
    }
    this.logger.log(
      `Online payment on (${config.isLive ? 'LIVE' : 'sandbox'}). The gateway calls back ${config.apiUrl}, and sends the client to ${config.appUrl}.`,
    );
    for (const warning of sslcommerzAddressWarnings(config))
      this.logger.warn(warning);
  }

  /** Whether online payment is switched on at all (the store id and password are set). */
  isOn(): boolean {
    return this.sslcommerz.config() !== null;
  }

  /**
   * Where the client's browser is sent when a payment ends. There is always one: a payment cannot be started at
   * all until it is set (readSslcommerzConfig gives no settings without it).
   */
  appUrl(): string {
    const config = this.sslcommerz.config();
    if (!config)
      throw new ServiceUnavailableException(
        'Online payment is not switched on',
      );
    return config.appUrl;
  }

  /** The client starts paying one of their orders online. Gives back the gateway page to open. */
  async start(orderId: string, amount: number, clientUserId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        referenceCode: true,
        orderStatus: true,
        isOnHold: true,
        isPricePending: true,
        dueAmount: true,
        client: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.client.userId !== clientUserId)
      throw new ForbiddenException('This is not your order');

    const payAmount = Math.floor(amount);
    if (payAmount < 1)
      throw new BadRequestException('The amount must be at least ৳1');
    // One rule for every way of paying: an order nobody has been found for yet is never payable.
    const problem = advanceProblem(
      { ...order, dueAmount: Number(order.dueAmount) },
      payAmount,
      await readAdvanceLimits(this.prisma),
    );
    if (problem) throw new BadRequestException(problem);

    const payer = await this.prisma.user.findUnique({
      where: { id: clientUserId },
      select: { name: true, mobileNumber: true, email: true },
    });

    const tranId = this.newTranId();
    await this.prisma.gatewayPayment.create({
      data: {
        purpose: 'ORDER_ADVANCE',
        tranId,
        payerId: clientUserId,
        orderId: order.id,
        amount: payAmount,
      },
    });

    const { gatewayUrl } = await this.sslcommerz.initiate({
      tranId,
      amount: payAmount,
      productName: `Order ${order.referenceCode}`,
      customerName: payer?.name || 'Client',
      customerPhone: payer?.mobileNumber || '',
      customerEmail: payer?.email,
    });
    return { tranId, gatewayUrl };
  }

  /**
   * "Accept & Pay": the client accepts a digital order's price by paying it (owner, 2026-12-29).
   *
   * Accepting and paying are one action, so there is no moment where a price is agreed and the money is not in.
   * Nothing about the order changes here -- the quote is still PENDING and the order is still Negotiating --
   * until `settle()` has the gateway's word for the money. Then the quote is accepted and the payment is put
   * against the order, which leaves nothing due and the order Active with its deadline running.
   *
   * The ordinary advance rules do not apply: this is not an advance towards a bill, it *is* the bill, and under
   * those rules an order with no agreed price may only take the small pending-price advance.
   */
  async startQuoteAccept(quoteId: string, clientUserId: string) {
    const quote = await this.prisma.orderQuote.findUnique({
      where: { id: quoteId },
      select: {
        id: true,
        status: true,
        totalAmount: true,
        order: {
          select: {
            id: true,
            referenceCode: true,
            orderStatus: true,
            serviceKind: true,
            isPricePending: true,
            advancePaid: true,
            client: { select: { userId: true } },
          },
        },
      },
    });
    if (!quote) throw new NotFoundException('Price not found');
    const order = quote.order;
    if (order.client.userId !== clientUserId)
      throw new ForbiddenException('This is not your order');
    if (order.serviceKind !== ServiceKind.DIGITAL)
      throw new BadRequestException(
        'Only a digital order’s price is accepted by paying it',
      );
    if (quote.status !== QuoteStatus.PENDING || !order.isPricePending)
      throw new BadRequestException(
        'This price was already answered or replaced',
      );
    if (!QUOTE_PAYABLE_STATUSES.includes(order.orderStatus))
      throw new BadRequestException('This order is no longer open');

    // What is left of the offered price: money already paid towards the order comes off it.
    const payAmount = Math.max(
      1,
      Math.floor(Number(quote.totalAmount) - Number(order.advancePaid)),
    );
    const payer = await this.prisma.user.findUnique({
      where: { id: clientUserId },
      select: { name: true, mobileNumber: true, email: true },
    });
    const tranId = this.newTranId();
    await this.prisma.gatewayPayment.create({
      data: {
        purpose: QUOTE_ACCEPT,
        tranId,
        payerId: clientUserId,
        orderId: order.id,
        amount: payAmount,
        payload: { quoteId: quote.id } as unknown as Prisma.InputJsonValue,
      },
    });
    const { gatewayUrl } = await this.sslcommerz.initiate({
      tranId,
      amount: payAmount,
      productName: `Order ${order.referenceCode}`,
      customerName: payer?.name || 'Client',
      customerPhone: payer?.mobileNumber || '',
      customerEmail: payer?.email,
    });
    return { tranId, gatewayUrl, amount: payAmount };
  }

  /**
   * A digital order is paid for before it exists (owner, 2026-12-29): the order body is kept on the payment
   * attempt and placed by `settle()` once the money is really in. A package is paid in full, a custom request
   * pays the booking fee an admin set. Nothing is written to the orders table here.
   */
  async startDigitalCheckout(body: DigitalCheckoutDto, clientUserId: string) {
    const payAmount = await this.checkout.amountFor(body);
    const payer = await this.prisma.user.findUnique({
      where: { id: clientUserId },
      select: { name: true, mobileNumber: true, email: true },
    });
    const tranId = this.newTranId();
    await this.prisma.gatewayPayment.create({
      data: {
        purpose: DIGITAL_CHECKOUT,
        tranId,
        payerId: clientUserId,
        amount: payAmount,
        payload: body as unknown as Prisma.InputJsonValue,
      },
    });
    const { gatewayUrl } = await this.sslcommerz.initiate({
      tranId,
      amount: payAmount,
      productName: 'Digital order',
      customerName: payer?.name || 'Client',
      customerPhone: payer?.mobileNumber || '',
      customerEmail: payer?.email,
    });
    return { tranId, gatewayUrl, amount: payAmount };
  }

  /** Our own id for one attempt, sent to the gateway as its tran_id. */
  private newTranId() {
    return `SP${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  }

  /**
   * The gateway told us about a payment (its IPN, or the browser coming back). The money is counted only if the
   * gateway's own validation call says so, for the amount we started with.
   */
  async settle(
    tranId: string,
    valId: string,
  ): Promise<{ status: string; orderId: string | null }> {
    const row = await this.prisma.gatewayPayment.findUnique({
      where: { tranId },
      select: {
        id: true,
        status: true,
        amount: true,
        orderId: true,
        purpose: true,
        payerId: true,
        payload: true,
      },
    });
    if (!row) throw new NotFoundException('Unknown payment');
    if (row.status === PAID) return { status: PAID, orderId: row.orderId };

    const checked = await this.sslcommerz.validate(valId);
    const isGood = ['VALID', 'VALIDATED'].includes(
      checked.status.toUpperCase(),
    );
    const expected = Number(row.amount);
    if (
      !isGood ||
      checked.currency.toUpperCase() !== 'BDT' ||
      checked.amount + 0.01 < expected
    ) {
      const reason = !isGood
        ? `The gateway says: ${checked.status}`
        : `Expected ৳${expected} BDT, the gateway says ${checked.amount} ${checked.currency}`;
      await this.markNotPaid(tranId, 'FAILED', reason);
      return { status: 'FAILED', orderId: row.orderId };
    }

    // Written before the money is applied, and only from INITIATED, so two answers arriving together cannot both
    // credit the same payment.
    const claimed = await this.prisma.gatewayPayment.updateMany({
      where: { tranId, status: INITIATED },
      data: {
        status: PAID,
        paidAt: new Date(),
        valId,
        cardType: checked.cardType,
        bankTranId: checked.bankTranId,
      },
    });
    if (claimed.count === 0) return { status: PAID, orderId: row.orderId };

    /*
     * A digital order that did not exist until now: the money is in, so it is placed. A failure here leaves the
     * row PAID with the reason on it, for the office to place by hand -- the client's money is real either way,
     * and losing the payment would be far worse than an order that needs one person's attention.
     */
    let orderId = row.orderId;
    if (!orderId && row.purpose === DIGITAL_CHECKOUT) {
      try {
        const placed = await this.checkout.place(row.payload, row.payerId);
        orderId = placed.id;
        await this.prisma.gatewayPayment.update({
          where: { tranId },
          data: { orderId },
        });
      } catch (error) {
        this.logger.error(
          `Paid online but the digital order could not be placed (${tranId}): ${String(error)}`,
        );
        await this.prisma.gatewayPayment.update({
          where: { tranId },
          data: {
            failReason: `Paid, but the order could not be placed: ${String(error)}`.slice(0, 300),
          },
        });
        return { status: PAID, orderId: null };
      }
    }

    /*
     * "Accept & Pay": the money is in, so the price the client paid for is accepted now -- before it is put
     * against the order, so the order has its price by the time the payment lands on it. A failure here leaves
     * the row PAID with the reason on it: the client's money is real, and the office finishes it by hand.
     */
    if (orderId && row.purpose === QUOTE_ACCEPT) {
      const quoteId = (row.payload as { quoteId?: string } | null)?.quoteId;
      try {
        if (!quoteId) throw new Error('the payment carries no price to accept');
        await this.quotes.acceptPaidQuote(quoteId, row.payerId);
      } catch (error) {
        this.logger.error(
          `Paid online but the price could not be accepted (${tranId}): ${String(error)}`,
        );
        await this.prisma.gatewayPayment.update({
          where: { tranId },
          data: {
            failReason:
              `Paid, but the price could not be accepted: ${String(error)}`.slice(
                0,
                300,
              ),
          },
        });
        return { status: PAID, orderId };
      }
    }

    if (orderId) {
      try {
        await this.advance.confirmGatewayAdvance(
          orderId,
          expected,
          tranId,
          methodOf(checked.cardType),
        );
      } catch (error) {
        // The money is really in the company's account, so the row stays PAID: the office settles it by hand.
        this.logger.error(
          `Paid online but not applied to order ${orderId} (${tranId}): ${String(error)}`,
        );
        await this.prisma.gatewayPayment.update({
          where: { tranId },
          data: {
            failReason:
              `Paid, but not applied to the order: ${String(error)}`.slice(
                0,
                300,
              ),
          },
        });
      }
    }
    return { status: PAID, orderId };
  }

  /** The client gave up, or the gateway refused it. Nothing is credited, and the counselor is told. */
  async markNotPaid(
    tranId: string,
    status: 'FAILED' | 'CANCELLED',
    reason?: string,
  ) {
    const changed = await this.prisma.gatewayPayment.updateMany({
      where: { tranId, status: INITIATED },
      data: { status, ...(reason ? { failReason: reason.slice(0, 300) } : {}) },
    });
    // Only the first answer tells anyone: the gateway's IPN and the browser both come back about the same attempt.
    if (changed.count > 0) await this.tellCounselor(tranId, status, reason);
  }

  /**
   * A payment that did not go through is the office's business (owner, 2026-12-17): the counselor on the order is
   * told at once, so they can call the client and help them finish it. Best effort, like every notification: it
   * never blocks or undoes anything.
   */
  private async tellCounselor(
    tranId: string,
    status: string,
    reason?: string | null,
  ) {
    try {
      const row = await this.prisma.gatewayPayment.findUnique({
        where: { tranId },
        select: { orderId: true, amount: true },
      });
      if (!row?.orderId || !this.notifier) return;
      const word = status === 'CANCELLED' ? 'cancelled' : 'failed';
      await this.notifier.notifyOrder(row.orderId, {
        to: ['COUNSELOR'],
        text: `An online payment ${word}: ৳${Number(row.amount)}`,
        body: reason
          ? `${reason}. The client may need help finishing it.`
          : 'The client may need help finishing it.',
      });
    } catch (error) {
      this.logger.warn(
        `The counselor could not be told about payment ${tranId}: ${String(error)}`,
      );
    }
  }

  /**
   * Where to put the client back after paying: the chat of the order they were paying for, so the answer is read
   * where the order lives and no page of its own is needed.
   */
  async chatOf(
    tranId: string,
  ): Promise<{ categoryId: string | null; orderId: string | null }> {
    const row = await this.prisma.gatewayPayment.findUnique({
      where: { tranId },
      select: {
        orderId: true,
        order: {
          select: {
            categoryId: true,
            service: { select: { categoryId: true } },
          },
        },
      },
    });
    return {
      categoryId:
        row?.order?.categoryId ?? row?.order?.service?.categoryId ?? null,
      orderId: row?.orderId ?? null,
    };
  }

  /** What the app shows about one attempt (the page the client lands on asks for it). */
  async statusOf(tranId: string, payerId: string) {
    const row = await this.prisma.gatewayPayment.findUnique({
      where: { tranId },
      select: {
        status: true,
        amount: true,
        orderId: true,
        payerId: true,
        failReason: true,
      },
    });
    if (!row) throw new NotFoundException('Unknown payment');
    if (row.payerId !== payerId)
      throw new ForbiddenException('This is not your payment');
    return {
      status: row.status,
      amount: Number(row.amount),
      orderId: row.orderId,
      failReason: row.failReason,
    };
  }
}
