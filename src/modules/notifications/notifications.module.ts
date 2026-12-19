import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatGateway } from '../chat/chat.gateway';
import { ChatModule } from '../chat/chat.module';
import { USER_PRESENCE } from '../chat/user-presence';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { PushModule } from '../push/push.module';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { OrderNotifierService } from './order-notifier.service';

/** The bell: news kept for one person, with its own read mark. Imported by whatever has news to send. */
@Module({
  imports: [PrismaModule, ChatModule, PushModule],
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    OrderNotifierService,
    { provide: USER_EVENT_PUBLISHER, useExisting: ChatGateway },
    // The same gateway answers "is this person's app open right now": push is only for the ones who are away.
    { provide: USER_PRESENCE, useExisting: ChatGateway },
  ],
  exports: [NotificationsService, OrderNotifierService],
})
export class NotificationsModule {}
