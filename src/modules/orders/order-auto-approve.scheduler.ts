import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OrdersService } from './orders.service';
import { OrderExpenseClaimService } from '../order-expense-claim/order-expense-claim.service';

/**
 * The clock behind a provider's auto-approval (admin's toggle, off by default): every 5 minutes, hold / cancel
 * requests and job costs that waited an hour for an admin are approved. Each step claims its item first (PENDING
 * guard), so two servers running this never approve the same thing twice.
 */
@Injectable()
export class OrderAutoApproveScheduler {
  private readonly logger = new Logger(OrderAutoApproveScheduler.name);

  constructor(
    private readonly orders: OrdersService,
    private readonly claims: OrderExpenseClaimService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async tick(): Promise<void> {
    try {
      const requests = await this.orders.autoApproveDueRequests();
      const costs = await this.claims.autoApproveDue();
      if (requests + costs > 0) this.logger.log(`Auto-approved ${requests} request(s) and ${costs} cost claim(s)`);
    } catch (error) {
      // A database hiccup waits for the next tick; it never stops the app.
      this.logger.error('Auto-approval failed', error instanceof Error ? error.stack : String(error));
    }
  }
}
