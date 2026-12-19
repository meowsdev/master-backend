import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { OrderScheduleChangeService } from './order-schedule-change.service';

/** The clock behind "a schedule change nobody answered in three hours stands". */
@Injectable()
export class OrderScheduleChangeScheduler {
  private readonly logger = new Logger(OrderScheduleChangeScheduler.name);
  private readonly sweep = createSweep(
    this.logger,
    'Auto-approved unanswered schedule change(s)',
  );

  constructor(private readonly schedule: OrderScheduleChangeService) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async tick(): Promise<void> {
    await this.sweep(() => this.schedule.autoApproveDue());
  }
}
