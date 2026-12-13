import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ClientRatingController } from './client-rating.controller';
import { ClientRatingService } from './client-rating.service';
import { PartnerReviewModule } from '../partner-review/partner-review.module';

@Module({
  imports: [PrismaModule, PartnerReviewModule, NotificationsModule],
  controllers: [ClientRatingController],
  providers: [ClientRatingService],
})
export class ClientRatingModule {}
