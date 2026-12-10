import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProviderReviewController } from './provider-review.controller';
import { ProviderReviewService } from './provider-review.service';
import { ReviewPublishingService } from './review-publishing';
import { ReviewPublishingScheduler } from './review-publishing.scheduler';

@Module({
  imports: [PrismaModule, NotificationsModule],
  controllers: [ProviderReviewController],
  providers: [ProviderReviewService, ReviewPublishingService, ReviewPublishingScheduler],
  // The customer's rating (provider side) publishes through the same service.
  exports: [ReviewPublishingService],
})
export class ProviderReviewModule {}
