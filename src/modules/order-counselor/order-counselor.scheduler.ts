import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OrderCounselorService } from './order-counselor.service';

/** Every minute: running orders without a usable counselor (old ones, a turned-off account) are shared out. */
@Injectable()
export class OrderCounselorScheduler {
  private readonly logger = new Logger(OrderCounselorScheduler.name);
  private isRunning = false;

  constructor(private readonly counselors: OrderCounselorService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async sweep() {
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      const moved = await this.counselors.sweep();
      if (moved > 0)
        this.logger.log(`Gave ${moved} running order(s) a counselor`);
    } catch (error) {
      this.logger.warn(`Counselor sweep failed: ${(error as Error).message}`);
    } finally {
      this.isRunning = false;
    }
  }
}
