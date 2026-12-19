import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { DueReminderService } from './due-reminder.service';

/** The clock behind the daily due reminders. Kept apart so the service can be unit tested. */
@Injectable()
export class DueReminderScheduler {
  private readonly logger = new Logger(DueReminderScheduler.name);
  private readonly sweep = createSweep(this.logger, 'Sent due reminder(s)');

  constructor(private readonly reminders: DueReminderService) {}

  @Cron(CronExpression.EVERY_DAY_AT_10AM)
  async daily(): Promise<void> {
    await this.sweep(
      async () => (await this.reminders.remindDueAutomatically()).sent,
    );
  }
}
