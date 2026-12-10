import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ChatGateway } from '../chat/chat.gateway';
import { ChatModule } from '../chat/chat.module';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { OrderCounselorController } from './order-counselor.controller';
import { OrderCounselorScheduler } from './order-counselor.scheduler';
import { OrderCounselorService } from './order-counselor.service';
import { CounselorReportService } from './counselor-report.service';

@Module({
  imports: [PrismaModule, ChatModule, NotificationsModule],
  controllers: [OrderCounselorController],
  providers: [
    OrderCounselorService,
    CounselorReportService,
    OrderCounselorScheduler,
    { provide: USER_EVENT_PUBLISHER, useExisting: ChatGateway },
  ],
  exports: [OrderCounselorService],
})
export class OrderCounselorModule {}
