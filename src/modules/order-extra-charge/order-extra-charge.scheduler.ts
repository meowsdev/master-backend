import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { OrderExtraChargeService } from './order-extra-charge.service';

/** The clock behind "an app-less client's extra bill is approved after 15 minutes". Kept apart so the service can be unit tested. */
@Injectable()
export class OrderExtraChargeScheduler {
  private readonly logger = new Logger(OrderExtraChargeScheduler.name);
  private readonly sweep = createSweep(
    this.logger,
    'Auto-approved extra charge(s)',
  );

  constructor(private readonly extraCharges: OrderExtraChargeService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    await this.sweep(() => this.extraCharges.autoApproveDue());
  }
}
