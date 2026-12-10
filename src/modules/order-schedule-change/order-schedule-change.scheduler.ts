import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OrderScheduleChangeService } from './order-schedule-change.service';

/** The clock behind "a schedule change nobody answered in three hours stands". */
@Injectable()
export class OrderScheduleChangeScheduler {
  private readonly logger = new Logger(OrderScheduleChangeScheduler.name);

  constructor(private readonly schedule: OrderScheduleChangeService) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async tick(): Promise<void> {
    try {
      const approved = await this.schedule.autoApproveDue();
      if (approved > 0)
        this.logger.log(
          `Auto-approved ${approved} unanswered schedule change(s)`,
        );
    } catch (error) {
      // A missed run is caught by the next one; it must never take anything else down.
      this.logger.error(
        'Auto-approving schedule changes failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
