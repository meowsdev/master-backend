import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { BroadcastService } from './broadcast.service';

/** Every minute: send the broadcasts whose time has come. */
@Injectable()
export class BroadcastScheduler {
  private readonly logger = new Logger(BroadcastScheduler.name);
  private readonly sweep = createSweep(
    this.logger,
    'Sent scheduled broadcast(s)',
  );

  constructor(private readonly broadcasts: BroadcastService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    await this.sweep(() => this.broadcasts.sendDue());
  }
}
