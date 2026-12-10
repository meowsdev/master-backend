import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PaymentGateway } from '../order-completion/payment-gateway';
import { DUE_CASH_STATUS, DueCashService } from './due-cash.service';

type DueMethod = 'BKASH' | 'NAGAD' | 'CARD';

@Injectable()
export class ProviderWalletService {
  private readonly logger = new Logger(ProviderWalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PaymentGateway,
    private readonly dueCash: DueCashService,
  ) {}

  private async loadProvider(userId: string) {
    const provider = await this.prisma.providerProfile.findUnique({
      where: { userId },
      select: { id: true, walletBalance: true, isCompanyEmployee: true },
    });
    if (!provider) throw new NotFoundException('Provider profile not found');
    return provider;
  }

  /** A negative wallet is money the provider owes the platform (commission on cash jobs). */
  private toSummary(walletBalance: unknown) {
    const balance = Number(walletBalance);
    return { walletBalance: balance, dueAmount: balance < 0 ? -balance : 0 };
  }

  async summary(userId: string) {
    const provider = await this.loadProvider(userId);
    return {
      ...this.toSummary(provider.walletBalance),
      // A company employee is never blocked for a due (owner, 2026-12-09); the app says so instead of "no new orders".
      isCompanyEmployee: provider.isCompanyEmployee,
      // Cash paid for orders, waiting for their counselor to accept (any provider may pay a due in cash).
      pendingCash: await this.dueCash.pendingFor(provider.id),
    };
  }

  /** Pays the whole outstanding due. Nothing due means nothing to charge. */
  async payDue(userId: string, method: DueMethod) {
    const provider = await this.loadProvider(userId);
    const { dueAmount } = this.toSummary(provider.walletBalance);
    if (dueAmount <= 0) throw new BadRequestException('You have no due to pay');

    const result = await this.gateway.charge({ method, amount: dueAmount, orderId: `wallet-${provider.id}` });
    if (!result.success) throw new BadRequestException('The payment was not completed');

    return this.applyDuePayment(provider.id, dueAmount, method);
  }

  /**
   * The provider sent the due to the company's bKash by hand and an office person checked it (see the
   * manual-payment module). Never more than the due as it stands now, so an old proof cannot overpay the wallet.
   */
  async confirmManualDue(userId: string, amount: number) {
    const provider = await this.loadProvider(userId);
    const { dueAmount } = this.toSummary(provider.walletBalance);
    if (dueAmount <= 0) throw new BadRequestException('You have no due to pay');
    return this.applyDuePayment(provider.id, Math.min(amount, dueAmount), 'BKASH');
  }

  /** Credit the wallet and keep the pay history. Shared by an online and an approved manual payment. */
  private async applyDuePayment(providerId: string, dueAmount: number, method: DueMethod) {
    const summary = await this.prisma.$transaction(async (tx) => {
      // Adding the exact due (not "set to 0") keeps this correct if the balance moved during the charge.
      const updated = await tx.providerProfile.update({
        where: { id: providerId },
        data: { walletBalance: { increment: dueAmount } },
        select: { walletBalance: true },
      });
      const isBlocked = Number(updated.walletBalance) < 0;
      await tx.providerProfile.update({ where: { id: providerId }, data: { isBlockedForNegative: isBlocked, isAvailable: !isBlocked } });
      return this.toSummary(updated.walletBalance);
    });
    // The pay history (provider and staff). Best effort, after the money moved: a failure here never undoes a payment.
    try {
      await this.prisma.dueCashPayment.create({
        data: { providerId: providerId, amount: dueAmount, method, status: DUE_CASH_STATUS.CONFIRMED, reviewedAt: new Date() },
      });
    } catch (error) {
      this.logger.warn(`Online due payment not added to the history: ${error instanceof Error ? error.message : String(error)}`);
    }
    return summary;
  }
}
