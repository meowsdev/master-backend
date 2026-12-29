import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AdvanceLimits } from '../order-advance-payment/advance-rules';
import { maxAdvance } from '../order-advance-payment/advance-rules';
import {
  OrderConfirmNotice,
  toOrderConfirmNotice,
} from './order-confirm-notice';
import { SaveOrderConfirmNoticeDto } from './dto/order-confirm-flow.dto';

export const SETTINGS_ID = 'default';

/*
 * The two amounts for an order with no price yet. Fixed, not an admin's to set (owner, 2026-12-18): a custom job
 * whose price the partner has not fixed yet is asked for 300 taka, and 3000 is the most that may go in before there
 * is a bill to measure it against. Once the price is fixed, and for every package, the bill itself is the amount
 * asked for and the ceiling (see `offer`), and the client may change it to anything up to that.
 */
export const DEFAULT_PRICE_PENDING_ADVANCE = 300;
export const DEFAULT_PRICE_PENDING_ADVANCE_MAX = 3000;

type SettingsReader = {
  platformSetting?: {
    findUnique: PrismaService['platformSetting']['findUnique'];
  };
};

/**
 * What the payment gates need: the most that may be paid on an order that has no price yet. A settings row that
 * cannot be read falls back to the default rather than stopping a payment.
 */
export async function readAdvanceLimits(
  client: SettingsReader,
): Promise<AdvanceLimits> {
  try {
    const row = await client.platformSetting!.findUnique({
      where: { id: SETTINGS_ID },
      select: { pricePendingAdvanceMax: true },
    });
    return {
      pricePendingMax:
        row?.pricePendingAdvanceMax ?? DEFAULT_PRICE_PENDING_ADVANCE_MAX,
    };
  } catch {
    return { pricePendingMax: DEFAULT_PRICE_PENDING_ADVANCE_MAX };
  }
}

/** What the client's advance panel shows for this one order. */
export interface OrderAdvanceOffer {
  orderId: string;
  /** false when nothing may be paid at all (an order still waiting for a partner to be arranged). */
  canPay: boolean;
  /** Why not, when canPay is false. */
  reason: string | null;
  /** The amount the panel starts with: the whole bill, or the admin's amount while there is no price. */
  suggestedAmount: number;
  /** The most that may be paid now. */
  maxAmount: number;
  /** The price is not set yet: the partner writes it after seeing the work. */
  isPricePending: boolean;
  totalPrice: number;
  dueAmount: number;
  /** Already agreed to the notice: the panel is not shown again. */
  hasAgreedToNotice: boolean;
}

/*
 * Everything the client sees right after confirming an order (owner, 2026-12-17): the offer to pay in advance, the
 * notice they agree to, and the admin's editing of both. The order itself is already confirmed and saved before any
 * of this; nothing here can change, hold or cancel it.
 */
@Injectable()
export class OrderConfirmFlowService {
  constructor(private readonly prisma: PrismaService) {}

  /** The words both panels show. Public: a client reads them while placing an order. */
  async notice(): Promise<OrderConfirmNotice> {
    const row = await this.prisma.platformSetting.findUnique({
      where: { id: SETTINGS_ID },
      select: { orderConfirmNotice: true },
    });
    return toOrderConfirmNotice(row?.orderConfirmNotice);
  }

  /*
   * ADMIN: what the panels say. The two amounts are still answered, so nothing that reads this breaks, but they are
   * the fixed figures above and no longer come from the row (owner, 2026-12-18).
   */
  async settings() {
    const row = await this.prisma.platformSetting.findUnique({
      where: { id: SETTINGS_ID },
      select: { orderConfirmNotice: true },
    });
    return {
      notice: toOrderConfirmNotice(row?.orderConfirmNotice),
      pricePendingAdvance: DEFAULT_PRICE_PENDING_ADVANCE,
      pricePendingAdvanceMax: DEFAULT_PRICE_PENDING_ADVANCE_MAX,
    };
  }

  /*
   * ADMIN: save them. Only the switch, the points and the benefits are kept; headings, first lines, button labels
   * and the two amounts are fixed, so whatever is sent for them is ignored rather than refused (an older client
   * still sending the whole shape keeps working).
   */
  async saveSettings(dto: SaveOrderConfirmNoticeDto, adminId: string) {
    const notice = toOrderConfirmNotice(dto.notice);
    const data = {
      orderConfirmNotice: notice as unknown as object,
      pricePendingAdvance: DEFAULT_PRICE_PENDING_ADVANCE,
      pricePendingAdvanceMax: DEFAULT_PRICE_PENDING_ADVANCE_MAX,
      updatedById: adminId,
    };
    await this.prisma.platformSetting.upsert({
      where: { id: SETTINGS_ID },
      update: data,
      create: { id: SETTINGS_ID, ...data },
    });
    return this.settings();
  }

  /** The client's own order, as the advance panel needs it. */
  async offer(
    orderId: string,
    clientUserId: string,
  ): Promise<OrderAdvanceOffer> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderStatus: true,
        isOnHold: true,
        isPricePending: true,
        totalPrice: true,
        dueAmount: true,
        noticeAgreedAt: true,
        client: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.client.userId !== clientUserId)
      throw new ForbiddenException('This is not your order');

    const row = await this.prisma.platformSetting.findUnique({
      where: { id: SETTINGS_ID },
      select: { pricePendingAdvance: true, pricePendingAdvanceMax: true },
    });
    const limits = {
      pricePendingMax:
        row?.pricePendingAdvanceMax ?? DEFAULT_PRICE_PENDING_ADVANCE_MAX,
    };
    const due = Number(order.dueAmount);
    const most = maxAdvance(
      {
        orderStatus: order.orderStatus,
        isOnHold: order.isOnHold,
        isPricePending: order.isPricePending,
        dueAmount: due,
      },
      limits,
    );
    // With a price, the whole bill is asked for and the client may lower it; without one, the admin's amount.
    const suggested = order.isPricePending
      ? Math.min(
          row?.pricePendingAdvance ?? DEFAULT_PRICE_PENDING_ADVANCE,
          most,
        )
      : most;
    return {
      orderId: order.id,
      canPay: most > 0,
      reason:
        most > 0
          ? null
          : order.isOnHold
            ? 'A partner has not been arranged for this order yet.'
            : 'There is nothing left to pay on this order.',
      suggestedAmount: suggested,
      maxAmount: most,
      isPricePending: Boolean(order.isPricePending),
      totalPrice: Number(order.totalPrice),
      dueAmount: due,
      hasAgreedToNotice: order.noticeAgreedAt !== null,
    };
  }

  /**
   * The one running order the client is asked about when they open the site or the app (owner, 2026-12-17): their
   * order a partner has accepted and is working on, with something still to pay. Nothing is owed, the work is
   * finished or no partner is arranged yet: nobody is asked for anything.
   */
  async runningOrderToRemind(clientUserId: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        client: { userId: clientUserId },
        orderStatus: { in: [OrderStatus.ACCEPTED, OrderStatus.IN_PROGRESS] },
        isOnHold: false,
        unservedAt: null,
        OR: [{ dueAmount: { gt: 0 } }, { isPricePending: true }],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, referenceCode: true },
    });
    return order
      ? { orderId: order.id, referenceCode: order.referenceCode }
      : null;
  }

  /** The client agreed to the notice. Saved once; agreeing again changes nothing. */
  async agreeToNotice(orderId: string, clientUserId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        noticeAgreedAt: true,
        client: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.client.userId !== clientUserId)
      throw new ForbiddenException('This is not your order');
    if (order.noticeAgreedAt) return { agreedAt: order.noticeAgreedAt };
    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: { noticeAgreedAt: new Date() },
      select: { noticeAgreedAt: true },
    });
    return { agreedAt: updated.noticeAgreedAt };
  }
}
