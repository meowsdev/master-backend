import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BroadcastService } from './broadcast.service';

/** Every minute: send the broadcasts whose time has come. */
@Injectable()
export class BroadcastScheduler {
  private readonly logger = new Logger(BroadcastScheduler.name);

  constructor(private readonly broadcasts: BroadcastService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    try {
      const count = await this.broadcasts.sendDue();
      if (count > 0) this.logger.log(`Sent ${count} scheduled broadcast(s)`);
    } catch (error) {
      this.logger.error(
        'Scheduled broadcasts failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
