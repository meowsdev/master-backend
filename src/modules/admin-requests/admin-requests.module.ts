import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatGateway } from '../chat/chat.gateway';
import { ChatModule } from '../chat/chat.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { AdminRequestAlertsService } from './admin-request-alerts.service';
import { AdminRequestsController } from './admin-requests.controller';

/** Alerts admins about waiting requests and tells requesters the answer. Imported by the modules that raise them. */
@Module({
  imports: [PrismaModule, ChatModule, NotificationsModule],
  controllers: [AdminRequestsController],
  providers: [
    AdminRequestAlertsService,
    { provide: USER_EVENT_PUBLISHER, useExisting: ChatGateway },
  ],
  exports: [AdminRequestAlertsService],
})
export class AdminRequestsModule {}
