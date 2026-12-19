import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { OrderDispatchService } from './order-dispatch.service';

/** The clock behind the "no answer in 1-2 minutes, ask the next five" rule. Kept apart so the service can be unit tested. */
@Injectable()
export class OrderDispatchScheduler {
  private readonly logger = new Logger(OrderDispatchScheduler.name);
  /*
   * This is the fastest cron in the app. Without the guard a single slow round trip let a second run
   * pick up the same pending orders and offer them to two waves of partners at once.
   */
  private readonly sweep = createSweep(
    this.logger,
    'Offered order(s) to the next group',
  );

  constructor(private readonly dispatch: OrderDispatchService) {}

  @Cron(CronExpression.EVERY_10_SECONDS)
  async tick(): Promise<void> {
    await this.sweep(() => this.dispatch.advanceExpiredWaves());
  }
}
