import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMode,
  PaymentStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PaymentGateway } from '../order-completion/payment-gateway';
import { PayAdvanceDto } from './dto/pay-advance.dto';
import { creditOnlineMoney } from '../partner-wallet/wallet-ledger';
import { advanceProblem } from './advance-rules';
import { readAdvanceLimits } from '../order-confirm-flow/order-confirm-flow.service';
import {
  ORDER_EVERYONE,
  OrderNotifierService,
} from '../notifications/order-notifier.service';

/**
 * When the client may still pay on an order: from the moment they confirm it (owner, 2026-12-17: paying early is
 * what puts the job ahead of the queue), while a partner works on it, and on an order already marked Complete that
 * nevertheless still owes.
 *
 * That last case exists because the admin's status box used to complete an order without taking the client's
 * payment, leaving a bill nobody could settle: the client's due card refused it and so did this service. It is
 * refused at the source now ("complete means paid", owner 2026-12-13), but the orders already in that state must
 * still be payable. It opens nothing new: a properly completed order owes 0, and a payment must be at least ৳1
 * and never more than the due, so there is nothing to pay on one.
 *
 * An order nobody has been found for (staff's Unassigned, or Unserved where no partner works) is never payable,
 * whatever its status: that is checked with the rest in advance-rules.ts.
 */
const PAYABLE_STATUSES: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PROGRESS,
  OrderStatus.COMPLETED,
];

@Injectable()
export class OrderAdvancePaymentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PaymentGateway,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /**
   * The client pays part of the bill early, before the work starts or in the middle of it.
   * It lowers the order's due, so the final payment asks only for what is left.
   */
  async pay(
    orderId: string,
    dto: PayAdvanceDto,
    actor: { id: string; role: UserRole },
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderStatus: true,
        isOnHold: true,
        isPricePending: true,
        totalPrice: true,
        dueAmount: true,
        advancePaid: true,
        partnerId: true,
        client: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.client.userId !== actor.id)
      throw new ForbiddenException('Only the client of this order can pay');
    const problem = advanceProblem(
      { ...order, dueAmount: Number(order.dueAmount) },
      dto.amount,
      await readAdvanceLimits(this.prisma),
    );
    if (problem) throw new BadRequestException(problem);

    const result = await this.gateway.charge({
      method: dto.method,
      amount: dto.amount,
      orderId,
    });
    if (!result.success)
      throw new BadRequestException('The payment was not completed');

    return this.applyAdvance(
      order,
      dto.amount,
      dto.method,
      result.transactionId,
      actor.id,
    );
  }

  /**
   * The client sent the money to the company's bKash by hand and an office person checked it (see the
   * manual-payment module). The order is re-read, so the amount is checked against the due as it is now.
   */
  async confirmManualAdvance(
    orderId: string,
    amount: number,
    transactionId: string,
  ) {
    return this.confirmCheckedPayment(
      orderId,
      amount,
      transactionId,
      PaymentMode.BKASH,
    );
  }

  /**
   * The online gateway's own validation call says the money arrived (SSLCommerz; see the payment-gateway module).
   * The same rules and the same effect as an approved manual payment; only the method differs, since the client
   * may have paid by card, bKash or Nagad.
   */
  async confirmGatewayAdvance(
    orderId: string,
    amount: number,
    transactionId: string,
    method: PaymentMode,
  ) {
    return this.confirmCheckedPayment(orderId, amount, transactionId, method);
  }

  /** The money is known to have arrived: check it against the order as it is now, then take it off the due. */
  private async confirmCheckedPayment(
    orderId: string,
    amount: number,
    transactionId: string,
    method: PaymentMode,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderStatus: true,
        isOnHold: true,
        isPricePending: true,
        totalPrice: true,
        dueAmount: true,
        advancePaid: true,
        partnerId: true,
        client: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const problem = advanceProblem(
      { ...order, dueAmount: Number(order.dueAmount) },
      amount,
      await readAdvanceLimits(this.prisma),
    );
    if (problem) throw new BadRequestException(problem);
    return this.applyAdvance(order, amount, method, transactionId, null);
  }

  /** Take the money off the order's due and keep the receipt. Shared by an online and an approved manual payment. */
  private async applyAdvance(
    order: {
      id: string;
      orderStatus: OrderStatus;
      totalPrice: unknown;
      dueAmount: unknown;
      advancePaid: unknown;
      partnerId?: string | null;
      /** No price yet: the advance is kept, and the due stays 0 until a quote is accepted. */
      isPricePending?: boolean | null;
    },
    payAmount: number,
    method: PaymentMode,
    transactionId: string,
    exceptUserId: string | null,
  ) {
    const orderId = order.id;
    const due = Number(order.dueAmount);
    /*
     * An order whose price is not set yet owes 0 until the partner's quote is accepted, and the advance is still
     * taken (owner, 2026-12-17). The due stays 0 rather than going below it; acceptedQuotePrices and the Work
     * Complete settlement both take advancePaid off the bill once there is one, so the money is never lost.
     */
    const remaining = Number(Math.max(0, due - payAmount).toFixed(2));
    const isFullyPaid = remaining === 0 && !order.isPricePending;
    const paid = await this.prisma.$transaction(async (tx) => {
      // Matching the due we read makes two simultaneous payments (or a payment during completion) conflict
      // instead of both succeeding against the same balance.
      const updated = await tx.order.updateMany({
        where: {
          id: orderId,
          dueAmount: order.dueAmount as Prisma.Decimal,
          orderStatus: { in: PAYABLE_STATUSES },
        },
        data: {
          advancePaid: { increment: payAmount },
          dueAmount: remaining,
          paymentStatus: isFullyPaid
            ? PaymentStatus.PAID
            : PaymentStatus.PARTIAL,
        },
      });
      if (updated.count === 0)
        throw new ConflictException(
          'The order changed while paying. Please check the amount and try again.',
        );

      await tx.orderAdvancePayment.create({
        data: {
          orderId,
          amount: payAmount,
          method,
          transactionId,
          totalAtPayment: order.totalPrice as Prisma.Decimal,
          dueAfter: remaining,
        },
      });

      /*
       * Money that arrives on an order already marked Complete has to reach the partner here.
       *
       * On a normal order the settlement credits every online payment at once (finishOrder sums the advances
       * and calls creditOnlineMoney). An order completed from the admin's status box was never settled that
       * way, so a payment made afterwards would otherwise sit in the company's account and never show in the
       * partner's wallet. The commission was already taken when the order was completed, so none is taken
       * again: the whole amount is the partner's, and it clears like any other online credit.
       */
      if (order.orderStatus === OrderStatus.COMPLETED && order.partnerId) {
        await creditOnlineMoney(tx, {
          partnerId: order.partnerId,
          orderId,
          onlineAmount: payAmount,
          commission: 0,
        });
      }

      return {
        advancePaid: Number(order.advancePaid) + payAmount,
        dueAmount: remaining,
      };
    });
    void this.notifier?.notifyOrder(orderId, {
      to: ORDER_EVERYONE,
      text: `The client paid ৳${payAmount}`,
      body: order.isPricePending
        ? 'Paid in advance, before the price is set.'
        : remaining > 0
          ? `৳${remaining} left`
          : 'The whole bill is paid.',
      ...(exceptUserId ? { exceptUserId } : {}),
    });
    return paid;
  }
}
