import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OrderTimingService } from './order-timing.service';

/** The clock behind "a request for more time the customer did not answer is accepted on its own". */
@Injectable()
export class OrderTimingScheduler {
  private readonly logger = new Logger(OrderTimingScheduler.name);

  constructor(private readonly timing: OrderTimingService) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async tick(): Promise<void> {
    try {
      const accepted = await this.timing.autoAcceptDue();
      if (accepted > 0)
        this.logger.log(
          `Auto-accepted ${accepted} unanswered time extension(s)`,
        );
    } catch (error) {
      // A missed run is caught by the next one; it must never take anything else down.
      this.logger.error(
        'Auto-accepting time extensions failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
