import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { OrderTimingService } from './order-timing.service';

/** The clock behind "a request for more time the client did not answer is accepted on its own". */
@Injectable()
export class OrderTimingScheduler {
  private readonly logger = new Logger(OrderTimingScheduler.name);
  private readonly sweep = createSweep(
    this.logger,
    'Auto-accepted unanswered time extension(s)',
  );

  constructor(private readonly timing: OrderTimingService) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async tick(): Promise<void> {
    await this.sweep(() => this.timing.autoAcceptDue());
  }
}
