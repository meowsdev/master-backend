import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PartnerReviewController } from './partner-review.controller';
import { PartnerReviewService } from './partner-review.service';
import { ReviewPublishingService } from './review-publishing';
import { ReviewPublishingScheduler } from './review-publishing.scheduler';

@Module({
  imports: [PrismaModule, NotificationsModule],
  controllers: [PartnerReviewController],
  providers: [
    PartnerReviewService,
    ReviewPublishingService,
    ReviewPublishingScheduler,
  ],
  // The client's rating (partner side) publishes through the same service.
  exports: [ReviewPublishingService],
})
export class PartnerReviewModule {}
