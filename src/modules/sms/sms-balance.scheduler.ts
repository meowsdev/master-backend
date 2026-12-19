import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { UserRole } from '@prisma/client';
import { createSweep } from '../../common/sweep';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SmsService } from './sms.service';
import { getSmsConfig } from './sms.config';
import { affordableSms } from './sms-cost';

/**
 * Once a day, both SMS accounts' balances in the log (a warning when low), and — when the sending account has
 * dropped below SMS_MIN_BALANCE — a line in every admin's bell telling them to recharge (owner, 2026-12-19). The
 * reminder matters because a flat balance stops the login OTP, not just notices.
 *
 * Its own class so SmsService, which the login flow imports, does not pull in @nestjs/schedule (ESM-only; the unit
 * tests cannot load it). The reminder is raised only from the daily run, never at start-up, so restarting the
 * server does not fill the bell.
 */
@Injectable()
export class SmsBalanceScheduler {
  private readonly logger = new Logger(SmsBalanceScheduler.name);
  private readonly sweep = createSweep(this.logger, 'Logged SMS balances');

  constructor(
    private readonly sms: SmsService,
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_9AM)
  async logDailyBalance(): Promise<void> {
    await this.sweep(async () => {
      await this.sms.logBalances();
      await this.remindAdminsIfLow();
      // SmsService writes the balances it found; there is no count to report here.
      return 0;
    });
  }

  /** Below the floor: every admin's bell, with what the balance still pays for. Never throws. */
  async remindAdminsIfLow(): Promise<void> {
    try {
      const config = getSmsConfig();
      if (!config.enabled) return;
      const { balance } = await this.sms.activeBalance(true);
      if (balance === null || balance >= config.minBalance) return;
      const left = affordableSms(balance, config.costPerSms);
      const admins = await this.prisma.user.findMany({
        where: { role: UserRole.ADMIN },
        select: { id: true },
      });
      for (const admin of admins)
        await this.notifications?.notify({
          userId: admin.id,
          type: 'INFO',
          title: `SMS balance is low: Tk ${balance} left (about ${left} SMS).`,
          body: `Below Tk ${config.minBalance}, broadcast SMS stops and only the login OTP keeps sending. Recharge the gateway account.`,
        });
    } catch (error) {
      this.logger.warn(
        `Low-balance reminder not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
