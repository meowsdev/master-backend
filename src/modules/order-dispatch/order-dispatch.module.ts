import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ChatGateway } from '../chat/chat.gateway';
import { ChatModule } from '../chat/chat.module';
import { PartnerLevelingModule } from '../partner-leveling/partner-leveling.module';
import { PartnerLevelingService } from '../partner-leveling/partner-leveling.service';
import { DispatchRankingController } from './dispatch-ranking.controller';
import { OrderDispatchController } from './order-dispatch.controller';
import { OrderDispatchScheduler } from './order-dispatch.scheduler';
import { OrderDispatchService } from './order-dispatch.service';
import { OrderReassignmentService } from './order-reassignment.service';
import {
  LEVEL_METRICS,
  PartnerRankingService,
} from './partner-ranking.service';
import { PartnerRankingScheduler } from './partner-ranking.scheduler';
import { USER_EVENT_PUBLISHER } from './user-events';

@Module({
  imports: [
    PrismaModule,
    ChatModule,
    PartnerLevelingModule,
    NotificationsModule,
  ],
  controllers: [OrderDispatchController, DispatchRankingController],
  providers: [
    OrderDispatchService,
    OrderReassignmentService,
    OrderDispatchScheduler,
    PartnerRankingService,
    PartnerRankingScheduler,
    { provide: USER_EVENT_PUBLISHER, useExisting: ChatGateway },
    { provide: LEVEL_METRICS, useExisting: PartnerLevelingService },
  ],
  exports: [OrderDispatchService, OrderReassignmentService],
})
export class OrderDispatchModule {}
