import { Injectable, NotFoundException } from '@nestjs/common';
import { OrderStatus, PaymentMode } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PartnerWithdrawalService } from './partner-withdrawal.service';
import { approvedCostsByOrder, partnerIncome } from './partner-income';

/** Months shown in the monthly breakdown, this month included. */
const MONTHS_SHOWN = 6;
/** Most recent completed orders listed as transactions. */
const TRANSACTIONS_SHOWN = 30;
/** Taken but not finished yet: their income is still to come. */
const ACTIVE_STATUSES: OrderStatus[] = [
  OrderStatus.ACCEPTED,
  OrderStatus.IN_PROGRESS,
];

const monthKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

/**
 * The partner's earnings page. A job's income is its bill minus the approved parts / costs and the platform's
 * commission, plus the tip (partner-income.ts: the parts money only comes back to them, it is not income).
 * Cash jobs: the partner collected the money and owes the commission (the wallet due). Online jobs: the
 * platform received the money and the partner's share went into the wallet (see wallet-ledger.ts).
 */
@Injectable()
export class PartnerEarningsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly withdrawals: PartnerWithdrawalService,
  ) {}

  async earnings(userId: string, now = new Date()) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: { id: true, walletBalance: true },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');

    const [completed, active, wallet] = await Promise.all([
      this.prisma.order.findMany({
        // Completed jobs, and cancelled ones the client paid cash for (commission was taken on what was paid).
        where: {
          partnerId: partner.id,
          OR: [
            { orderStatus: OrderStatus.COMPLETED },
            {
              orderStatus: OrderStatus.CANCELLED,
              cancelSettledAt: { not: null },
            },
          ],
        },
        select: {
          id: true,
          orderStatus: true,
          cancelPaidAmount: true,
          cancelSettledAt: true,
          referenceCode: true,
          totalPrice: true,
          adminCommission: true,
          commissionRate: true,
          completedAt: true,
          updatedAt: true,
          service: { select: { name: true } },
          paymentMode: true,
          tipAmount: true,
        },
      }),
      this.prisma.order.aggregate({
        where: {
          partnerId: partner.id,
          orderStatus: { in: ACTIVE_STATUSES },
          isPricePending: false,
        },
        _count: true,
        _sum: { totalPrice: true, adminCommission: true },
      }),
      this.withdrawals.balance(partner.id, Number(partner.walletBalance), now),
    ]);

    const costsOf = await approvedCostsByOrder(
      this.prisma,
      completed.map((order) => order.id),
    );
    const rows = completed
      .map((order) => {
        const isCancelled = order.orderStatus === OrderStatus.CANCELLED;
        const billed = isCancelled
          ? Number(order.cancelPaidAmount ?? 0)
          : Number(order.totalPrice);
        const commission = Number(order.adminCommission);
        const tip = isCancelled ? 0 : Number(order.tipAmount ?? 0);
        const costs = costsOf.get(order.id) ?? 0;
        // A cancelled order's money is the cash the partner took.
        const paymentMode = isCancelled
          ? PaymentMode.CASH
          : (order.paymentMode ?? PaymentMode.CASH);
        return {
          orderId: order.id,
          referenceCode: order.referenceCode,
          serviceName: order.service.name,
          // An order completed before completedAt was recorded falls back to its last change.
          completedAt:
            (isCancelled ? order.cancelSettledAt : order.completedAt) ??
            order.updatedAt,
          isCancelled,
          billed,
          commission,
          commissionRate: Number(order.commissionRate),
          tip,
          costs,
          net: partnerIncome({ billed, costs, commission, tip }),
          isCash: paymentMode === PaymentMode.CASH,
        };
      })
      .sort((a, b) => b.completedAt.getTime() - a.completedAt.getTime());

    const sum = (
      items: typeof rows,
      pick: (row: (typeof rows)[number]) => number,
    ) => items.reduce((total, row) => total + pick(row), 0);

    // The last MONTHS_SHOWN months, oldest first, each with its totals (zero when nothing was completed).
    const months = Array.from({ length: MONTHS_SHOWN }, (_, index) =>
      monthKey(
        new Date(
          now.getFullYear(),
          now.getMonth() - (MONTHS_SHOWN - 1 - index),
          1,
        ),
      ),
    );
    const monthly = months.map((month) => {
      const inMonth = rows.filter((row) => monthKey(row.completedAt) === month);
      return {
        month,
        orders: inMonth.length,
        billed: sum(inMonth, (row) => row.billed),
        commission: sum(inMonth, (row) => row.commission),
        tips: sum(inMonth, (row) => row.tip),
        costs: sum(inMonth, (row) => row.costs),
        net: sum(inMonth, (row) => row.net),
      };
    });

    const completedRows = rows.filter((row) => !row.isCancelled);
    const billedTotal = sum(completedRows, (row) => row.billed);
    const balance = Number(partner.walletBalance);
    const cashRows = rows.filter((row) => row.isCash);
    const onlineRows = rows.filter((row) => !row.isCash);

    return {
      summary: {
        netIncome: sum(rows, (row) => row.net),
        thisMonth: monthly[MONTHS_SHOWN - 1].net,
        lastMonth: monthly[MONTHS_SHOWN - 2].net,
        completedOrders: completedRows.length,
        averageOrderValue:
          completedRows.length > 0
            ? Math.round(billedTotal / completedRows.length)
            : 0,
        tips: sum(rows, (row) => row.tip),
        commissionPaid: sum(rows, (row) => row.commission),
        // Parts / costs approved on these jobs: spent on the work and paid back, so not part of the income.
        costsTotal: sum(rows, (row) => row.costs),
        cashIncome: sum(cashRows, (row) => row.net),
        onlineIncome: sum(onlineRows, (row) => row.net),
        // Jobs taken and priced but not finished: what they should bring in after commission.
        expectedEarnings:
          Number(active._sum.totalPrice ?? 0) -
          Number(active._sum.adminCommission ?? 0),
        activeOrders: active._count,
        // A negative wallet is what the partner owes the platform.
        dueAmount: balance < 0 ? -balance : 0,
      },
      // The withdraw card: what can be withdrawn now, what is still clearing, waiting and already paid out.
      wallet: { balance, ...wallet },
      monthly,
      transactions: rows.slice(0, TRANSACTIONS_SHOWN).map((row) => ({
        ...row,
        paymentMode: row.isCash ? 'CASH' : 'ONLINE',
      })),
    };
  }
}
