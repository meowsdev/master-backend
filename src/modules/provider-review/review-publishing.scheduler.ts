import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ReviewPublishingService } from './review-publishing';

/** Every 10 minutes: publish the reviews of orders whose review window is over. */
@Injectable()
export class ReviewPublishingScheduler {
  private readonly logger = new Logger(ReviewPublishingScheduler.name);

  constructor(private readonly publishing: ReviewPublishingService) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async tick(): Promise<void> {
    try {
      const count = await this.publishing.publishDue();
      if (count > 0)
        this.logger.log(`Published the reviews of ${count} order(s)`);
    } catch (error) {
      this.logger.error(
        'Review publishing failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
