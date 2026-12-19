import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PaymentGateway } from '../order-completion/payment-gateway';
import { DUE_CASH_STATUS, DueCashService } from './due-cash.service';

type DueMethod = 'BKASH' | 'NAGAD' | 'CARD';

@Injectable()
export class PartnerWalletService {
  private readonly logger = new Logger(PartnerWalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PaymentGateway,
    private readonly dueCash: DueCashService,
  ) {}

  private async loadPartner(userId: string) {
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId },
      select: { id: true, walletBalance: true, isCompanyEmployee: true },
    });
    if (!partner) throw new NotFoundException('Partner profile not found');
    return partner;
  }

  /** A negative wallet is money the partner owes the platform (commission on cash jobs). */
  private toSummary(walletBalance: unknown) {
    const balance = Number(walletBalance);
    return { walletBalance: balance, dueAmount: balance < 0 ? -balance : 0 };
  }

  async summary(userId: string) {
    const partner = await this.loadPartner(userId);
    return {
      ...this.toSummary(partner.walletBalance),
      // A company employee is never blocked for a due (owner, 2026-12-09); the app says so instead of "no new orders".
      isCompanyEmployee: partner.isCompanyEmployee,
      // Cash paid for orders, waiting for their counselor to accept (any partner may pay a due in cash).
      pendingCash: await this.dueCash.pendingFor(partner.id),
    };
  }

  /** Pays the whole outstanding due. Nothing due means nothing to charge. */
  async payDue(userId: string, method: DueMethod) {
    const partner = await this.loadPartner(userId);
    const { dueAmount } = this.toSummary(partner.walletBalance);
    if (dueAmount <= 0) throw new BadRequestException('You have no due to pay');

    const result = await this.gateway.charge({
      method,
      amount: dueAmount,
      orderId: `wallet-${partner.id}`,
    });
    if (!result.success)
      throw new BadRequestException('The payment was not completed');

    return this.applyDuePayment(partner.id, dueAmount, method);
  }

  /**
   * The partner sent the due to the company's bKash by hand and an office person checked it (see the
   * manual-payment module). Never more than the due as it stands now, so an old proof cannot overpay the wallet.
   */
  async confirmManualDue(userId: string, amount: number) {
    const partner = await this.loadPartner(userId);
    const { dueAmount } = this.toSummary(partner.walletBalance);
    if (dueAmount <= 0) throw new BadRequestException('You have no due to pay');
    return this.applyDuePayment(
      partner.id,
      Math.min(amount, dueAmount),
      'BKASH',
    );
  }

  /** Credit the wallet and keep the pay history. Shared by an online and an approved manual payment. */
  private async applyDuePayment(
    partnerId: string,
    dueAmount: number,
    method: DueMethod,
  ) {
    const summary = await this.prisma.$transaction(async (tx) => {
      // Adding the exact due (not "set to 0") keeps this correct if the balance moved during the charge.
      const updated = await tx.partnerProfile.update({
        where: { id: partnerId },
        data: { walletBalance: { increment: dueAmount } },
        select: { walletBalance: true },
      });
      const isBlocked = Number(updated.walletBalance) < 0;
      await tx.partnerProfile.update({
        where: { id: partnerId },
        data: { isBlockedForNegative: isBlocked, isAvailable: !isBlocked },
      });
      return this.toSummary(updated.walletBalance);
    });
    // The pay history (partner and staff). Best effort, after the money moved: a failure here never undoes a payment.
    try {
      await this.prisma.dueCashPayment.create({
        data: {
          partnerId: partnerId,
          amount: dueAmount,
          method,
          status: DUE_CASH_STATUS.CONFIRMED,
          reviewedAt: new Date(),
        },
      });
    } catch (error) {
      this.logger.warn(
        `Online due payment not added to the history: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return summary;
  }
}
