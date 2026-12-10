import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CustomerRatingController } from './customer-rating.controller';
import { CustomerRatingService } from './customer-rating.service';
import { ProviderReviewModule } from '../provider-review/provider-review.module';

@Module({
  imports: [PrismaModule, ProviderReviewModule, NotificationsModule],
  controllers: [CustomerRatingController],
  providers: [CustomerRatingService],
})
export class CustomerRatingModule {}
