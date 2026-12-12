import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { counselorMay } from '../auth/counselor-permissions';
import {
  OrderCreator,
  OrderStatus,
  Prisma,
  ServiceKind,
  QuoteStatus,
  UserRole,
} from '@prisma/client';
import { assertNoPhoneNumber } from '../../common/contact-privacy';
import { isOrderStaff } from '../auth/role-policy';
import {
  DEFAULT_COMMISSION_PERCENT,
  commissionFor,
} from '../orders/orders.helpers';
import { PrismaService } from '../../prisma/prisma.service';
import { OrderNotifierService } from '../notifications/order-notifier.service';
import { shiftOnResume, slotWindow } from '../order-timing/timing-rules';
import { assertValidSchedule } from '../order-placement/order-schedule';
import {
  CreateOrderQuoteDto,
  OrderQuoteItemDto,
  QuoteItemType,
} from './dto/create-order-quote.dto';

type Actor = { id: string; role: UserRole };

/** How many quotes a provider may send for one custom order (each new one replaces the unanswered one). */
export const maxQuotesPerOrder = () =>
  Number(process.env.ORDER_QUOTE_MAX_PER_ORDER) || 3;

/** How many prices a quotation order (made from the + button's Quotation) may get: the first and its edits. */
export const maxQuotationPrices = () =>
  Number(process.env.ORDER_QUOTATION_MAX_PRICES) || 10;

/** A quotation order not accepted this long after its latest price (or after a provider took it) goes on hold. */
export const QUOTATION_ACCEPT_HOURS = 72;

/** The hold reason the 72-hour rule writes; a new price or the customer's acceptance lifts only this hold. */
export const QUOTATION_AUTO_HOLD_REASON =
  'Quotation not accepted within 72 hours';

/**
 * A customer who has not verified their number (OTP) cannot answer a price in the app, so a price sent to them is
 * accepted by itself this long after it was sent (owner, 2026-12-07). A verified customer answers it as before.
 */
export const UNVERIFIED_QUOTE_AUTO_ACCEPT_MINUTES = 15;

/** The provider can price the job once they have taken it: after the visit, before or during the work. */
const QUOTABLE_STATUSES: OrderStatus[] = [
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PROGRESS,
];

const ORDER_SELECT = {
  id: true,
  // A digital order's price is one amount and may carry a new delivery deadline (owner, 2026-12-12).
  serviceKind: true,
  orderStatus: true,
  isPricePending: true,
  advancePaid: true,
  commissionRate: true,
  createdByRole: true,
  isOnHold: true,
  holdReason: true,
  // For moving the deadline when the hold is lifted (order-timing).
  isTimed: true,
  heldAt: true,
  arrivedAt: true,
  completedAt: true,
  bookingDetail: { select: { scheduledDate: true, timeSlot: true } },
  customer: { select: { userId: true } },
  provider: { select: { userId: true } },
  technician: { select: { userId: true } },
} as const;

/** A frozen line of a sent price. Old quotes hold only label and amount. */
export interface QuoteItem {
  label: string;
  amount: number;
  type?: QuoteItemType;
  purpose?: string | null;
  quantity?: number;
  unitPrice?: number;
  isOptional?: boolean;
}

const roundMoney = (value: number) => Math.round(value * 100) / 100;

/**
 * A quotation order: made by a provider or an admin from the + button's Quotation (not a customer's own custom
 * order). It is priced like any custom order, and also takes an admin's prices and the 72-hour hold.
 */
export const isQuotationOrder = (order: { createdByRole: OrderCreator }) =>
  order.createdByRole !== OrderCreator.CUSTOMER;

/**
 * Pure: the frozen lines and the total of a price. A line with a quantity and a unit price gets its amount from
 * them; a line that may not be needed is listed but not counted.
 */
export function buildQuoteItems(dtoItems: OrderQuoteItemDto[]) {
  const items: QuoteItem[] = dtoItems.map((item) => {
    const hasBreakdown =
      item.quantity !== undefined && item.unitPrice !== undefined;
    const line: QuoteItem = {
      label: item.label.trim(),
      amount: hasBreakdown
        ? roundMoney(item.quantity! * item.unitPrice!)
        : item.amount,
    };
    if (item.type) line.type = item.type;
    if (item.purpose?.trim()) line.purpose = item.purpose.trim();
    if (hasBreakdown) {
      line.quantity = item.quantity;
      line.unitPrice = item.unitPrice;
    }
    if (item.isOptional) line.isOptional = true;
    return line;
  });
  const totalAmount = roundMoney(
    items
      .filter((item) => !item.isOptional)
      .reduce((sum, item) => sum + item.amount, 0),
  );
  if (totalAmount <= 0)
    throw new BadRequestException(
      'The price needs at least one line that is not optional',
    );
  return { items, totalAmount };
}

/**
 * A timed order with a readable visit time that the provider has not arrived at yet. (An order arrival cannot be
 * marked on — old, or without a visit time — never waits for it.)
 */
export const mustArriveBeforePricing = (order: {
  isTimed: boolean;
  arrivedAt: Date | null;
  bookingDetail: { scheduledDate: Date; timeSlot: string } | null;
}) =>
  order.isTimed &&
  !order.arrivedAt &&
  order.bookingDetail !== null &&
  slotWindow(
    order.bookingDetail.scheduledDate,
    order.bookingDetail.timeSlot,
  ) !== null;

/** The customer reads and downloads these, so they cannot carry a phone number. */
export function assertQuoteHasNoPhoneNumber(dto: CreateOrderQuoteDto) {
  dto.items.forEach((item) => {
    assertNoPhoneNumber(item.label);
    assertNoPhoneNumber(item.purpose);
  });
  assertNoPhoneNumber(dto.note);
}

/** Lifts the 72-hour hold (and only that hold) once there is a new price or the customer has accepted. */
const liftAutoHold = (
  order: {
    isOnHold: boolean;
    holdReason: string | null;
  } & Parameters<typeof shiftOnResume>[0],
): Prisma.OrderUpdateInput | null =>
  order.isOnHold && order.holdReason === QUOTATION_AUTO_HOLD_REASON
    ? // The time on hold moves the arrival / work deadline, so the hold never makes the provider late.
      {
        isOnHold: false,
        holdReason: null,
        heldAt: null,
        ...shiftOnResume(order),
      }
    : null;

/**
 * A custom order has no price until the customer accepts a quote. A customer's own custom order: the provider
 * visits and sends a quote. A quotation order (the + button's Quotation, by a provider or an admin): it is made
 * with its first price. Once a provider has taken it, the order chat opens: the customer asks, the provider or an
 * admin answers and can edit the price (raise or lower). Accepting makes the quote the order's price; rejecting cancels the order. A quotation order
 * not accepted within 72 hours of its latest price goes on hold.
 */
@Injectable()
export class OrderQuoteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: OrderNotifierService,
  ) {}

  private async loadOrder(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: ORDER_SELECT,
    });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  /**
   * The delivery deadline sent with a digital order's price. Home & Field never has one here: its visit day is
   * moved with a schedule change, which the other side approves.
   */
  private resolveDeadline(
    order: { serviceKind: ServiceKind },
    deadline?: string,
  ): Date | null {
    if (!deadline) return null;
    if (order.serviceKind !== ServiceKind.DIGITAL)
      throw new BadRequestException(
        'Only a digital order carries a delivery deadline with its price',
      );
    assertValidSchedule(deadline, '', new Date(), { requireSlot: false });
    return new Date(`${deadline}T00:00:00.000Z`);
  }

  async send(orderId: string, dto: CreateOrderQuoteDto, actor: Actor) {
    const order = await this.loadOrder(orderId);
    const isQuotation = isQuotationOrder(order);
    const isAdminOnQuotation =
      isQuotation &&
      (actor.role === UserRole.ADMIN ||
        counselorMay(actor.role, 'canIssueQuotations'));
    const isWorkingOnOrder =
      order.provider.userId === actor.id ||
      order.technician?.userId === actor.id;
    if (!isWorkingOnOrder && !isAdminOnQuotation)
      throw new ForbiddenException(
        isQuotation
          ? 'Only the provider handling this order or an admin can change its price'
          : 'Only the provider handling this order can send a price',
      );
    if (!order.isPricePending)
      throw new BadRequestException('This order already has a price');
    // A price is changed only once a provider has taken the order: the order chat is open then, so the customer
    // and the provider (or an admin) talk it over first. A pending order's provider is only a stand-in.
    const canPriceNow = QUOTABLE_STATUSES.includes(order.orderStatus);
    if (!canPriceNow)
      throw new BadRequestException('Accept the order before sending a price');
    // The provider / technician prices the job after seeing it: on a timed order with a visit time, they press
    // "পৌঁছেছি, কাজ শুরু" at the customer's place first. Admins (on a quotation) and untimed orders are not held.
    if (isWorkingOnOrder && mustArriveBeforePricing(order))
      throw new BadRequestException(
        'আগে কাস্টমারের বাসায় পৌঁছে "পৌঁছেছি, কাজ শুরু" চাপুন, তারপর দাম পাঠান',
      );

    const limit = isQuotation ? maxQuotationPrices() : maxQuotesPerOrder();
    const sent = await this.prisma.orderQuote.count({ where: { orderId } });
    if (sent >= limit)
      throw new BadRequestException(
        `A price can be sent at most ${limit} times`,
      );

    assertQuoteHasNoPhoneNumber(dto);
    const { items, totalAmount } = buildQuoteItems(dto.items);
    const deadline = this.resolveDeadline(order, dto.deadline);
    const resume = liftAutoHold(order);

    const created = await this.prisma.$transaction(async (tx) => {
      // A newer price replaces one the customer has not answered yet.
      await tx.orderQuote.updateMany({
        where: { orderId, status: QuoteStatus.PENDING },
        data: { status: QuoteStatus.REPLACED, respondedAt: new Date() },
      });
      // A new price restarts the 72 hours, so the hold they ran out into is lifted.
      if (resume)
        await tx.order.update({ where: { id: orderId }, data: resume });
      // A digital order's new delivery deadline goes with the price the customer is accepting.
      if (deadline)
        await tx.orderBookingDetail.update({
          where: { orderId },
          data: { scheduledDate: deadline },
        });
      return tx.orderQuote.create({
        data: {
          orderId,
          requestedById: actor.id,
          items: items as unknown as Prisma.InputJsonValue,
          totalAmount,
          note: dto.note?.trim() || null,
        },
      });
    });
    // The customer has to Accept it before the work starts.
    await this.notifier.notifyOrder(orderId, {
      to: ['CUSTOMER', 'COUNSELOR'],
      text: `দাম পাঠানো হয়েছে ৳${totalAmount}`,
      body: 'Accept করলে কাজ শুরু হবে।',
      exceptUserId: actor.id,
    });
    return created;
  }

  async list(orderId: string, actor: Actor) {
    const order = await this.loadOrder(orderId);
    const isParty = [
      order.customer.userId,
      order.provider.userId,
      order.technician?.userId,
    ].includes(actor.id);
    if (!isParty && !isOrderStaff(actor.role))
      throw new ForbiddenException('You are not part of this order');
    return this.prisma.orderQuote.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Only the order's customer answers. Accepting prices the order; rejecting cancels it. Both happen in one transaction. */
  async respond(
    quoteId: string,
    decision: 'ACCEPTED' | 'REJECTED',
    actor: Actor,
  ) {
    const quote = await this.prisma.orderQuote.findUnique({
      where: { id: quoteId },
    });
    if (!quote) throw new NotFoundException('Price not found');
    const order = await this.loadOrder(quote.orderId);
    if (order.customer.userId !== actor.id)
      throw new ForbiddenException(
        'Only the customer of this order can answer',
      );
    if (!QUOTABLE_STATUSES.includes(order.orderStatus))
      throw new BadRequestException('This order is no longer open');

    const answered = await this.prisma.$transaction(async (tx) => {
      // The PENDING guard makes a double tap (or two tabs) apply the answer once.
      const claimed = await tx.orderQuote.updateMany({
        where: { id: quoteId, status: QuoteStatus.PENDING },
        data: { status: decision, respondedAt: new Date() },
      });
      if (claimed.count === 0)
        throw new ConflictException(
          'This price was already answered or replaced',
        );

      if (decision === 'ACCEPTED') {
        await tx.order.update({
          where: { id: order.id },
          data: {
            ...acceptedQuotePrices(
              Number(quote.totalAmount),
              Number(order.advancePaid),
              Number(order.commissionRate),
            ),
            // Accepted after the 72 hours ran out: the order carries on.
            ...(liftAutoHold(order) ?? {}),
          },
        });
      } else {
        await tx.order.update({
          where: { id: order.id },
          data: { orderStatus: OrderStatus.CANCELLED },
        });
      }
      return tx.orderQuote.findUniqueOrThrow({ where: { id: quoteId } });
    });
    await this.notifier.notifyOrder(order.id, {
      to: ['PROVIDER', 'TECHNICIAN', 'COUNSELOR'],
      text:
        decision === 'ACCEPTED'
          ? `কাস্টমার দাম ৳${Number(quote.totalAmount)} Accept করেছেন`
          : `কাস্টমার দাম ৳${Number(quote.totalAmount)} Reject করেছেন, অর্ডার বাতিল`,
    });
    return answered;
  }

  /**
   * Unverified customers: every price still waiting 15 minutes after it was sent is accepted, exactly as if the
   * customer had pressed Accept (the order gets the price; the 72-hour hold, if any, is lifted). A customer who
   * verified meanwhile is left to answer. Returns how many prices it accepted.
   */
  async autoAcceptUnverifiedQuotes(now = new Date()): Promise<number> {
    const cutoff = new Date(
      now.getTime() - UNVERIFIED_QUOTE_AUTO_ACCEPT_MINUTES * 60 * 1000,
    );
    const due = await this.prisma.orderQuote.findMany({
      where: {
        status: QuoteStatus.PENDING,
        createdAt: { lte: cutoff },
        order: {
          isPricePending: true,
          orderStatus: { in: QUOTABLE_STATUSES },
          customer: { user: { isVerified: false } },
        },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, orderId: true, totalAmount: true },
      take: 100,
    });
    let accepted = 0;
    for (const quote of due) {
      const order = await this.loadOrder(quote.orderId);
      const done = await this.prisma.$transaction(async (tx) => {
        // Only if still unanswered and the customer is still unverified (answered or verified in between: left alone).
        const claimed = await tx.orderQuote.updateMany({
          where: {
            id: quote.id,
            status: QuoteStatus.PENDING,
            order: { customer: { user: { isVerified: false } } },
          },
          data: { status: QuoteStatus.ACCEPTED, respondedAt: now },
        });
        if (claimed.count === 0) return false;
        await tx.order.update({
          where: { id: order.id },
          data: {
            ...acceptedQuotePrices(
              Number(quote.totalAmount),
              Number(order.advancePaid),
              Number(order.commissionRate),
            ),
            ...(liftAutoHold(order) ?? {}),
          },
        });
        return true;
      });
      if (done) accepted += 1;
    }
    return accepted;
  }

  /**
   * The 72-hour rule: a running quotation order whose latest price the customer has not accepted within 72 hours
   * goes on hold. The hours count from that price, or from when a provider took the order if that was later (an
   * admin's quotation waits for a provider first). Only the hold flag changes; status and money stay as they are.
   * Returns how many orders it held.
   */
  async holdExpiredQuotations(now = new Date()): Promise<number> {
    const cutoff = new Date(
      now.getTime() - QUOTATION_ACCEPT_HOURS * 60 * 60 * 1000,
    );
    const candidates = await this.prisma.order.findMany({
      where: {
        isPricePending: true,
        isOnHold: false,
        createdByRole: { in: [OrderCreator.PROVIDER, OrderCreator.ADMIN] },
        orderStatus: { in: QUOTABLE_STATUSES },
        quotes: {
          some: { status: QuoteStatus.PENDING, createdAt: { lte: cutoff } },
        },
        OR: [{ acceptedAt: null }, { acceptedAt: { lte: cutoff } }],
      },
      select: { id: true },
      take: 200,
    });
    if (candidates.length === 0) return 0;

    // The same conditions again in the write, so an order accepted or re-priced in between is left alone.
    const held = await this.prisma.order.updateMany({
      where: {
        id: { in: candidates.map((order) => order.id) },
        isPricePending: true,
        isOnHold: false,
        orderStatus: { in: QUOTABLE_STATUSES },
        quotes: {
          some: { status: QuoteStatus.PENDING, createdAt: { lte: cutoff } },
        },
      },
      data: {
        isOnHold: true,
        holdReason: QUOTATION_AUTO_HOLD_REASON,
        heldAt: now,
      },
    });
    return held.count;
  }
}

/** The order's price fields once the customer accepts a quote. The platform's share uses the order's commission percent. */
export function acceptedQuotePrices(
  total: number,
  advancePaid: number,
  commissionPercent: number = DEFAULT_COMMISSION_PERCENT,
): Prisma.OrderUpdateInput {
  return {
    isPricePending: false,
    originalPrice: total,
    totalPrice: total,
    adminCommission: commissionFor(total, commissionPercent),
    dueAmount: Math.max(0, total - advancePaid),
  };
}
