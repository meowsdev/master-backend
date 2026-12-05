import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SmsService } from './sms.service';

/**
 * Once a day, both SMS accounts' balances in the log (a warning when low). Its own class so SmsService, which the
 * login flow imports, does not pull in @nestjs/schedule (ESM-only; the unit tests cannot load it).
 */
@Injectable()
export class SmsBalanceScheduler {
  constructor(private readonly sms: SmsService) {}

  @Cron(CronExpression.EVERY_DAY_AT_9AM)
  async logDailyBalance() {
    await this.sms.logBalances();
  }
}
