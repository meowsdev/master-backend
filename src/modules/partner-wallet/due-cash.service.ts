import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { OrderStatus, PaymentMode, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { UserEventPublisher } from '../order-dispatch/user-events';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { changeWalletBalance } from './wallet-ledger';

export const DUE_CASH_STATUS = {
  PENDING: 'PENDING',
  CONFIRMED: 'CONFIRMED',
  REJECTED: 'REJECTED',
} as const;

interface Actor {
  id: string;
  role: UserRole | string;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * A partner pays their due in cash (owner, 2026-12-09; docs/permanent-partners.md):
 * - every partner may (online stays too);
 * - they write any amount up to the due (less cash already waiting): ৳500 due, ৳200 now and the rest later is fine;
 * - the request goes to the counselor of their latest cash order (or, with none, to the admins), and is recorded on
 *   that order, whose details then show who took the cash; it waits until that counselor or any admin accepts it, and
 *   only then does the due go down.
 * Live alerts are best effort and never undo a payment.
 */
@Injectable()
export class DueCashService {
  private readonly logger = new Logger(DueCashService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(USER_EVENT_PUBLISHER)
    private readonly events?: UserEventPublisher,
  ) {}

  private async loadPartner(userId: string) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        walletBalance: true,
        user: { select: { name: true } },
      },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');
    return partner;
  }

  /** The partner's latest cash job (completed in cash, or cancelled after the client paid cash): its counselor takes the cash. */
  private latestCashOrder(partnerId: string) {
    return this.prisma.order.findFirst({
      where: {
        partnerId,
        adminCommission: { gt: 0 },
        OR: [
          { orderStatus: OrderStatus.COMPLETED, paymentMode: PaymentMode.CASH },
          {
            orderStatus: OrderStatus.CANCELLED,
            cancelSettledAt: { not: null },
          },
        ],
      },
      orderBy: [
        { completedAt: { sort: 'desc', nulls: 'last' } },
        { updatedAt: 'desc' },
      ],
      select: { id: true, referenceCode: true, counselorId: true },
    });
  }

  /** The partner's cash payments still waiting to be accepted, newest first. */
  async pendingFor(partnerId: string) {
    const payments = await this.prisma.dueCashPayment.findMany({
      where: { partnerId, status: DUE_CASH_STATUS.PENDING },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        amount: true,
        createdAt: true,
        order: { select: { referenceCode: true } },
      },
    });
    return payments.map((payment) => ({
      id: payment.id,
      amount: Number(payment.amount),
      createdAt: payment.createdAt,
      referenceCode: payment.order?.referenceCode ?? null,
    }));
  }

  /** For the partner's pay card: the most they can send now, who it goes to, and what already waits. */
  async myCash(userId: string) {
    const partner = await this.loadPartner(userId);
    return this.cashState(partner.id, Number(partner.walletBalance));
  }

  private async cashState(partnerId: string, walletBalance: number) {
    const [pending, order] = await Promise.all([
      this.pendingFor(partnerId),
      this.latestCashOrder(partnerId),
    ]);
    const waiting = pending.reduce((sum, payment) => sum + payment.amount, 0);
    const counselor = order?.counselorId
      ? await this.prisma.user.findUnique({
          where: { id: order.counselorId },
          select: { id: true, name: true, role: true },
        })
      : null;
    return {
      // The due less the cash already sent and waiting.
      maxAmount: round2(Math.max(0, -walletBalance - waiting)),
      // Null: the admins.
      receiver: counselor,
      pending,
    };
  }

  /** The partner says they paid `amount` in cash. It waits for the counselor of their latest cash order (or an admin). */
  async pay(userId: string, amount: number) {
    const partner = await this.loadPartner(userId);
    if (!(amount > 0)) throw new BadRequestException('Write how much you paid');
    const state = await this.cashState(
      partner.id,
      Number(partner.walletBalance),
    );
    if (state.maxAmount <= 0)
      throw new BadRequestException('You have no due to pay in cash now');
    if (round2(amount) > state.maxAmount)
      throw new BadRequestException(`You can pay ৳${state.maxAmount} at most`);

    const order = await this.latestCashOrder(partner.id);
    const receiverId = order?.counselorId ?? null;
    const payment = await this.prisma.dueCashPayment.create({
      data: {
        partnerId: partner.id,
        orderId: order?.id ?? null,
        amount: round2(amount),
        receiverId,
      },
      select: { id: true },
    });
    const alert = {
      id: payment.id,
      orderId: order?.id ?? null,
      referenceCode: order?.referenceCode ?? null,
      partnerUserId: userId,
      partnerName: partner.user.name,
      amount: round2(amount),
    };
    if (receiverId) this.tell(receiverId, 'dueCashRequest', alert);
    else await this.tellAdmins(alert);
    return this.myCash(userId);
  }

  /** The partner's own pay history: every due payment, cash and online, newest first. */
  async myHistory(userId: string) {
    const partner = await this.loadPartner(userId);
    return this.describe(
      { id: userId, role: UserRole.PARTNER },
      await this.prisma.dueCashPayment.findMany({
        where: { partnerId: partner.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    );
  }

  /** Staff: an order's cash payments, newest first, each saying whether this staff member may answer it. */
  async listForOrder(actor: Actor, orderId: string) {
    return this.describe(
      actor,
      await this.prisma.dueCashPayment.findMany({
        where: { orderId },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }

  /** Staff: a partner's pay history (cash and online), newest first. */
  async listForPartner(actor: Actor, partnerUserId: string) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId: partnerUserId },
      select: { id: true },
    });
    if (!partner) throw new NotFoundException('Partner not found');
    return this.describe(
      actor,
      await this.prisma.dueCashPayment.findMany({
        where: { partnerId: partner.id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    );
  }

  private async describe(
    actor: Actor,
    payments: Array<{
      id: string;
      orderId: string | null;
      amount: unknown;
      status: string;
      method: string;
      receiverId: string | null;
      reviewedById: string | null;
      reviewedAt: Date | null;
      reviewNote: string | null;
      createdAt: Date;
    }>,
  ) {
    const ids = [
      ...new Set(
        payments
          .flatMap((p) => [p.receiverId, p.reviewedById])
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const people = new Map(
      ids.length
        ? (
            await this.prisma.user.findMany({
              where: { id: { in: ids } },
              select: { id: true, name: true, role: true },
            })
          ).map((u) => [u.id, u])
        : [],
    );
    const orders = new Map(
      (
        await this.prisma.order.findMany({
          where: {
            id: {
              in: [
                ...new Set(
                  payments
                    .map((p) => p.orderId)
                    .filter((id): id is string => Boolean(id)),
                ),
              ],
            },
          },
          select: { id: true, referenceCode: true },
        })
      ).map((o) => [o.id, o.referenceCode]),
    );
    return payments.map((payment) => ({
      id: payment.id,
      orderId: payment.orderId,
      referenceCode: payment.orderId
        ? (orders.get(payment.orderId) ?? null)
        : null,
      amount: Number(payment.amount),
      status: payment.status,
      method: payment.method,
      createdAt: payment.createdAt,
      reviewedAt: payment.reviewedAt,
      reviewNote: payment.reviewNote,
      receiver: payment.receiverId
        ? (people.get(payment.receiverId) ?? null)
        : null,
      reviewedBy: payment.reviewedById
        ? (people.get(payment.reviewedById) ?? null)
        : null,
      canDecide:
        payment.status === DUE_CASH_STATUS.PENDING &&
        this.mayDecide(actor, payment.receiverId),
    }));
  }

  /** The order's counselor (or any admin) says whether the cash came. Accepting lowers the due by at most what is still owed. */
  async decide(
    actor: Actor,
    paymentId: string,
    isReceived: boolean,
    note?: string,
  ) {
    const payment = await this.prisma.dueCashPayment.findUnique({
      where: { id: paymentId },
      select: {
        id: true,
        partnerId: true,
        amount: true,
        receiverId: true,
        order: { select: { referenceCode: true } },
        partner: { select: { userId: true } },
      },
    });
    if (!payment) throw new NotFoundException('Cash payment not found');
    if (!this.mayDecide(actor, payment.receiverId))
      throw new ForbiddenException(
        "Only the order's counselor, or an admin, can answer this",
      );

    const status = isReceived
      ? DUE_CASH_STATUS.CONFIRMED
      : DUE_CASH_STATUS.REJECTED;
    const credited = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.dueCashPayment.updateMany({
        where: { id: paymentId, status: DUE_CASH_STATUS.PENDING },
        // Whoever pressed accept is the one who took the cash (shown in the order's details).
        data: {
          status,
          reviewedById: actor.id,
          reviewedAt: new Date(),
          reviewNote: note?.trim() || null,
        },
      });
      if (claimed.count === 0)
        throw new ConflictException('This cash payment was already answered');
      if (!isReceived) return 0;
      // Paid online meanwhile, or the due changed: never move the wallet past zero with this cash.
      const current = await tx.partnerProfile.findUniqueOrThrow({
        where: { id: payment.partnerId },
        select: { walletBalance: true },
      });
      const credit = round2(
        Math.min(
          Number(payment.amount),
          Math.max(0, -Number(current.walletBalance)),
        ),
      );
      if (credit > 0) await changeWalletBalance(tx, payment.partnerId, credit);
      return credit;
    });

    this.tell(payment.partner.userId, 'dueCashUpdated', {
      id: paymentId,
      status,
      amount: Number(payment.amount),
      credited,
      referenceCode: payment.order?.referenceCode ?? null,
    });
    return { id: paymentId, status, credited };
  }

  private mayDecide(actor: Actor, receiverId: string | null) {
    return (
      actor.role === UserRole.ADMIN ||
      (receiverId !== null && actor.id === receiverId)
    );
  }

  private async tellAdmins(payload: Record<string, unknown>) {
    try {
      const admins = await this.prisma.user.findMany({
        where: { role: UserRole.ADMIN },
        select: { id: true },
      });
      for (const admin of admins)
        this.tell(admin.id, 'dueCashRequest', payload);
    } catch (error) {
      this.logger.warn(
        `Cash payment alert not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private tell(
    userId: string,
    event: string,
    payload: Record<string, unknown>,
  ) {
    try {
      this.events?.publishToUser(userId, event, payload);
    } catch (error) {
      this.logger.warn(
        `Cash payment alert not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
