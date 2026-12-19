import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, WithdrawalStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AdminRequestAlertsService } from '../admin-requests/admin-request-alerts.service';
import { RequestWithdrawalDto } from './dto/withdrawal.dto';
import {
  changeWalletBalance,
  clearanceDays,
  clearanceSchedule,
  heldWithdrawalMessage,
  minWithdrawalAmount,
  pendingClearance,
  withdrawableFrom,
} from './wallet-ledger';

const PARTNER_SELECT = {
  id: true,
  companyName: true,
  walletBalance: true,
  user: {
    select: { id: true, name: true, username: true, mobileNumber: true },
  },
} satisfies Prisma.PartnerProfileSelect;

/**
 * Partner withdrawals. Asking holds the amount out of the wallet at once (so it cannot be spent twice); an
 * admin then sends the money outside the app and marks it paid, or rejects it and the amount goes back.
 * The partner may cancel while it is still pending. One pending request at a time.
 */
@Injectable()
export class PartnerWithdrawalService {
  constructor(
    private readonly prisma: PrismaService,
    // Admins hear of new requests; the partner hears the answer. Best effort, never blocks the money.
    @Optional() private readonly alerts?: AdminRequestAlertsService,
  ) {}

  private async loadPartner(userId: string) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: { id: true, walletBalance: true },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');
    return partner;
  }

  /**
   * The numbers on the partner's withdraw card. The balance includes online money still in its revision period
   * (held): it is theirs, shown in the balance, and only withdrawing it waits (`upcomingClearances` says when).
   */
  async balance(partnerId: string, walletBalance: number, now = new Date()) {
    const [clearing, pending, paid, schedule] = await Promise.all([
      pendingClearance(this.prisma, partnerId, now),
      this.prisma.withdrawalRequest.aggregate({
        where: { partnerId, status: WithdrawalStatus.PENDING },
        _sum: { amount: true },
      }),
      this.prisma.withdrawalRequest.aggregate({
        where: { partnerId, status: WithdrawalStatus.PAID },
        _sum: { amount: true },
      }),
      clearanceSchedule(this.prisma, partnerId, walletBalance, now),
    ]);
    return {
      // Everything that is theirs now: withdrawable plus still held (never negative: a due shows as a due).
      totalBalance: Math.max(0, walletBalance),
      availableForWithdrawal: withdrawableFrom(walletBalance, clearing),
      // Only what is still in the wallet: a due can already have used part of a credit.
      pendingClearance: Math.max(0, Math.min(clearing, walletBalance)),
      pendingWithdrawal: Number(pending._sum.amount ?? 0),
      withdrawn: Number(paid._sum.amount ?? 0),
      minWithdrawal: minWithdrawalAmount(),
      clearanceDays: clearanceDays(),
      /** When the held money becomes withdrawable, earliest first (ISO dates). */
      upcomingClearances: schedule.map((step) => ({
        amount: step.amount,
        availableAt: step.availableAt.toISOString(),
      })),
    };
  }

  async listMine(userId: string) {
    const partner = await this.loadPartner(userId);
    return this.prisma.withdrawalRequest.findMany({
      where: { partnerId: partner.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  async request(userId: string, dto: RequestWithdrawalDto) {
    const partner = await this.loadPartner(userId);
    const minimum = minWithdrawalAmount();
    if (dto.amount < minimum)
      throw new BadRequestException(`The smallest withdrawal is ৳${minimum}`);

    const created = await this.prisma.$transaction(async (tx) => {
      const open = await tx.withdrawalRequest.count({
        where: { partnerId: partner.id, status: WithdrawalStatus.PENDING },
      });
      if (open > 0)
        throw new ConflictException(
          'You already have a withdrawal waiting. Wait for it, or cancel it first.',
        );

      // Held out of the wallet only if the balance still covers it after what is clearing: the guard in the
      // WHERE makes two requests at once unable to take the same money.
      const clearing = await pendingClearance(tx, partner.id);
      const held = await tx.partnerProfile.updateMany({
        where: {
          id: partner.id,
          walletBalance: { gte: dto.amount + clearing },
        },
        data: { walletBalance: { decrement: dto.amount } },
      });
      if (held.count === 0) {
        // Say how much can go now, and when the rest (still in its revision period) can.
        const current = await tx.partnerProfile.findUnique({
          where: { id: partner.id },
          select: { walletBalance: true },
        });
        const walletBalance = Number(current?.walletBalance ?? 0);
        const schedule = await clearanceSchedule(tx, partner.id, walletBalance);
        throw new BadRequestException(
          heldWithdrawalMessage({
            asked: dto.amount,
            walletBalance,
            available: withdrawableFrom(walletBalance, clearing),
            schedule,
          }),
        );
      }

      return tx.withdrawalRequest.create({
        data: {
          partnerId: partner.id,
          amount: dto.amount,
          method: dto.method,
          accountNumber: dto.accountNumber.trim(),
          accountName: dto.accountName.trim(),
          bankName: dto.method === 'BANK' ? dto.bankName?.trim() : null,
          branchName:
            dto.method === 'BANK' ? dto.branchName?.trim() || null : null,
        },
      });
    });
    void this.alerts?.withdrawalCreated(created.id);
    return created;
  }

  async cancel(userId: string, withdrawalId: string) {
    const partner = await this.loadPartner(userId);
    const result = await this.close(
      withdrawalId,
      { partnerId: partner.id },
      { status: WithdrawalStatus.CANCELLED },
      true,
    );
    void this.alerts?.answered('WITHDRAWAL', withdrawalId);
    return result;
  }

  // ---- Admin ----

  listAll(status?: WithdrawalStatus) {
    return this.prisma.withdrawalRequest.findMany({
      where: status ? { status } : {},
      orderBy: {
        createdAt: status === WithdrawalStatus.PENDING ? 'asc' : 'desc',
      },
      take: 200,
      include: { partner: { select: PARTNER_SELECT } },
    });
  }

  async markPaid(
    withdrawalId: string,
    adminId: string,
    transactionRef: string,
    note?: string,
  ) {
    const result = await this.close(
      withdrawalId,
      {},
      {
        status: WithdrawalStatus.PAID,
        transactionRef: transactionRef.trim(),
        reviewNote: note?.trim() || null,
        reviewedById: adminId,
        reviewedAt: new Date(),
      },
      false,
    );
    void this.alerts?.withdrawalDecided(withdrawalId, adminId);
    return result;
  }

  async reject(withdrawalId: string, adminId: string, reason: string) {
    const result = await this.close(
      withdrawalId,
      {},
      {
        status: WithdrawalStatus.REJECTED,
        reviewNote: reason.trim(),
        reviewedById: adminId,
        reviewedAt: new Date(),
      },
      true,
    );
    void this.alerts?.withdrawalDecided(withdrawalId, adminId);
    return result;
  }

  /** Answers a PENDING request once (a double click or two admins apply it once); a refused one gives the amount back. */
  private async close(
    withdrawalId: string,
    owner: { partnerId?: string },
    data: Prisma.WithdrawalRequestUpdateManyMutationInput,
    isReturned: boolean,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const request = await tx.withdrawalRequest.findFirst({
        where: { id: withdrawalId, ...owner },
      });
      if (!request) throw new NotFoundException('Withdrawal not found');

      const claimed = await tx.withdrawalRequest.updateMany({
        where: { id: withdrawalId, status: WithdrawalStatus.PENDING },
        data,
      });
      if (claimed.count === 0)
        throw new ConflictException('This withdrawal was already answered');

      if (isReturned)
        await changeWalletBalance(
          tx,
          request.partnerId,
          Number(request.amount),
        );
      return tx.withdrawalRequest.findUniqueOrThrow({
        where: { id: withdrawalId },
        include: { partner: { select: PARTNER_SELECT } },
      });
    });
  }
}
