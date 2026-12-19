import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { PartnerRankingService } from './partner-ranking.service';

/** Every 15 minutes: each partner's dispatch numbers again. Kept apart so the ranking can be unit tested. */
@Injectable()
export class PartnerRankingScheduler {
  private readonly logger = new Logger(PartnerRankingScheduler.name);
  private readonly sweep = createSweep(
    this.logger,
    'Refreshed partner dispatch numbers',
  );

  constructor(private readonly ranking: PartnerRankingService) {}

  @Cron('0 */15 * * * *')
  async tick(): Promise<void> {
    await this.sweep(async () => {
      await this.ranking.handleRefreshCron();
      // The service logs its own per-partner counts; nothing to add to the sweep line.
      return 0;
    });
  }
}
