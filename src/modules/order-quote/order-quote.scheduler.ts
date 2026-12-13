import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { OrderQuoteService } from './order-quote.service';

/** The clock behind "a quotation not accepted within 72 hours goes on hold". Kept apart so the service can be unit tested. */
@Injectable()
export class OrderQuoteScheduler {
  private readonly logger = new Logger(OrderQuoteScheduler.name);
  /** Two clocks, two guards: a slow hold sweep must not block the minute-by-minute auto-accept. */
  private readonly acceptSweep = createSweep(
    this.logger,
    'Accepted price(s) for unverified customers after 15 minutes',
  );
  private readonly holdSweep = createSweep(
    this.logger,
    'Held quotation order(s) not accepted within 72 hours',
  );

  constructor(private readonly quotes: OrderQuoteService) {}

  /** Prices sent to customers who have not verified their number are accepted 15 minutes after they were sent. */
  @Cron(CronExpression.EVERY_MINUTE)
  async acceptForUnverified(): Promise<void> {
    await this.acceptSweep(() => this.quotes.autoAcceptUnverifiedQuotes());
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async tick(): Promise<void> {
    await this.holdSweep(() => this.quotes.holdExpiredQuotations());
  }
}
