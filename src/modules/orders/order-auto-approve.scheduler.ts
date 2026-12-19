import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { OrdersService } from './orders.service';
import { OrderExpenseClaimService } from '../order-expense-claim/order-expense-claim.service';

/**
 * The clock behind a partner's auto-approval (admin's toggle, off by default): every 5 minutes, hold / cancel
 * requests and job costs that waited an hour for an admin are approved. Each step claims its item first (PENDING
 * guard), so two servers running this never approve the same thing twice.
 */
@Injectable()
export class OrderAutoApproveScheduler {
  private readonly logger = new Logger(OrderAutoApproveScheduler.name);
  private readonly sweep = createSweep(
    this.logger,
    'Auto-approved request(s) and cost claim(s)',
  );

  constructor(
    private readonly orders: OrdersService,
    private readonly claims: OrderExpenseClaimService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async tick(): Promise<void> {
    await this.sweep(async () => {
      const requests = await this.orders.autoApproveDueRequests();
      const costs = await this.claims.autoApproveDue();
      return requests + costs;
    });
  }
}
