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
import {
  ORDER_EVERYONE,
  OrderNotifierService,
} from '../notifications/order-notifier.service';

/** An advance makes sense once a provider took the job and until it is settled. */
const ADVANCE_STATUSES: OrderStatus[] = [
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PROGRESS,
];

@Injectable()
export class OrderAdvancePaymentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PaymentGateway,
    @Optional() private readonly notifier?: OrderNotifierService,
  ) {}

  /**
   * The customer pays part of the bill early, before the work starts or in the middle of it.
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
        totalPrice: true,
        dueAmount: true,
        advancePaid: true,
        customer: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.customer.userId !== actor.id)
      throw new ForbiddenException('Only the customer of this order can pay');
    if (!ADVANCE_STATUSES.includes(order.orderStatus)) {
      throw new BadRequestException(
        'An advance can be paid once a provider has accepted the order and before it is completed',
      );
    }

    const due = Number(order.dueAmount);
    if (dto.amount > due)
      throw new BadRequestException(
        `The amount cannot be more than what is due (${due})`,
      );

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
   * The customer sent the money to the company's bKash by hand and an office person checked it (see the
   * manual-payment module). The order is re-read, so the amount is checked against the due as it is now.
   */
  async confirmManualAdvance(
    orderId: string,
    amount: number,
    transactionId: string,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderStatus: true,
        totalPrice: true,
        dueAmount: true,
        advancePaid: true,
        customer: { select: { userId: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (!ADVANCE_STATUSES.includes(order.orderStatus)) {
      throw new BadRequestException(
        'An advance can be paid once a provider has accepted the order and before it is completed',
      );
    }
    if (amount > Number(order.dueAmount)) {
      throw new BadRequestException(
        `The amount cannot be more than what is due (${Number(order.dueAmount)})`,
      );
    }
    return this.applyAdvance(
      order,
      amount,
      PaymentMode.BKASH,
      transactionId,
      null,
    );
  }

  /** Take the money off the order's due and keep the receipt. Shared by an online and an approved manual payment. */
  private async applyAdvance(
    order: {
      id: string;
      orderStatus: OrderStatus;
      totalPrice: unknown;
      dueAmount: unknown;
      advancePaid: unknown;
    },
    payAmount: number,
    method: PaymentMode,
    transactionId: string,
    exceptUserId: string | null,
  ) {
    const orderId = order.id;
    const due = Number(order.dueAmount);
    const remaining = Number((due - payAmount).toFixed(2));
    const paid = await this.prisma.$transaction(async (tx) => {
      // Matching the due we read makes two simultaneous payments (or a payment during completion) conflict
      // instead of both succeeding against the same balance.
      const updated = await tx.order.updateMany({
        where: {
          id: orderId,
          dueAmount: order.dueAmount as Prisma.Decimal,
          orderStatus: { in: ADVANCE_STATUSES },
        },
        data: {
          advancePaid: { increment: payAmount },
          dueAmount: remaining,
          paymentStatus:
            remaining === 0 ? PaymentStatus.PAID : PaymentStatus.PARTIAL,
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
      return {
        advancePaid: Number(order.advancePaid) + payAmount,
        dueAmount: remaining,
      };
    });
    void this.notifier?.notifyOrder(orderId, {
      to: ORDER_EVERYONE,
      text: `কাস্টমার ৳${payAmount} পেমেন্ট করেছেন`,
      body: remaining > 0 ? `বাকি ৳${remaining}` : 'পুরো বিল পরিশোধ হয়েছে।',
      ...(exceptUserId ? { exceptUserId } : {}),
    });
    return paid;
  }
}
