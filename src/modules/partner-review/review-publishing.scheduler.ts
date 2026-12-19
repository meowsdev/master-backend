import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import { ReviewPublishingService } from './review-publishing';

/** Every 10 minutes: publish the reviews of orders whose review window is over. */
@Injectable()
export class ReviewPublishingScheduler {
  private readonly logger = new Logger(ReviewPublishingScheduler.name);
  private readonly sweep = createSweep(
    this.logger,
    'Published the reviews of order(s)',
  );

  constructor(private readonly publishing: ReviewPublishingService) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async tick(): Promise<void> {
    await this.sweep(() => this.publishing.publishDue());
  }
}
