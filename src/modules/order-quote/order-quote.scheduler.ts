import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OrderQuoteService } from './order-quote.service';

/** The clock behind "a quotation not accepted within 72 hours goes on hold". Kept apart so the service can be unit tested. */
@Injectable()
export class OrderQuoteScheduler {
  private readonly logger = new Logger(OrderQuoteScheduler.name);

  constructor(private readonly quotes: OrderQuoteService) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async tick(): Promise<void> {
    try {
      const held = await this.quotes.holdExpiredQuotations();
      if (held > 0)
        this.logger.log(
          `Held ${held} quotation order(s) not accepted within 72 hours`,
        );
    } catch (error) {
      // A missed run is caught by the next one; it must never take anything else down.
      this.logger.error(
        'Holding expired quotations failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
