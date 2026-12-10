import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatGateway } from '../chat/chat.gateway';
import { ChatModule } from '../chat/chat.module';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { OrderNotifierService } from './order-notifier.service';

/** The bell: news kept for one person, with its own read mark. Imported by whatever has news to send. */
@Module({
  imports: [PrismaModule, ChatModule],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    OrderNotifierService,
    { provide: USER_EVENT_PUBLISHER, useExisting: ChatGateway },
  ],
  exports: [NotificationsService, OrderNotifierService],
})
export class NotificationsModule {}
