import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { OrderCounselorService } from './order-counselor.service';

/** Every minute: running orders without a usable counselor (old ones, a turned-off account) are shared out. */
@Injectable()
export class OrderCounselorScheduler {
  private readonly logger = new Logger(OrderCounselorScheduler.name);
  private readonly tickSweep = createSweep(
    this.logger,
    'Gave running order(s) a counselor',
  );

  constructor(private readonly counselors: OrderCounselorService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async sweep(): Promise<void> {
    await this.tickSweep(() => this.counselors.sweep());
  }
}
