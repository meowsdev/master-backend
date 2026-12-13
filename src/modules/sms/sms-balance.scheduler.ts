import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { SmsService } from './sms.service';

/**
 * Once a day, both SMS accounts' balances in the log (a warning when low). Its own class so SmsService, which the
 * login flow imports, does not pull in @nestjs/schedule (ESM-only; the unit tests cannot load it).
 */
@Injectable()
export class SmsBalanceScheduler {
  private readonly logger = new Logger(SmsBalanceScheduler.name);
  private readonly sweep = createSweep(this.logger, 'Logged SMS balances');

  constructor(private readonly sms: SmsService) {}

  @Cron(CronExpression.EVERY_DAY_AT_9AM)
  async logDailyBalance(): Promise<void> {
    await this.sweep(async () => {
      await this.sms.logBalances();
      // SmsService writes the balances it found; there is no count to report here.
      return 0;
    });
  }
}
