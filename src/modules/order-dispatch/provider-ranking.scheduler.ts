import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { ProviderRankingService } from './provider-ranking.service';

/** Every 15 minutes: each provider's dispatch numbers again. Kept apart so the ranking can be unit tested. */
@Injectable()
export class ProviderRankingScheduler {
  private readonly logger = new Logger(ProviderRankingScheduler.name);
  private readonly sweep = createSweep(this.logger, 'Refreshed provider dispatch numbers');

  constructor(private readonly ranking: ProviderRankingService) {}

  @Cron('0 */15 * * * *')
  async tick(): Promise<void> {
    await this.sweep(async () => {
      await this.ranking.handleRefreshCron();
      // The service logs its own per-provider counts; nothing to add to the sweep line.
      return 0;
    });
  }
}
