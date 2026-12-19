import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatModule } from '../chat/chat.module';
import { ChatGateway } from '../chat/chat.gateway';
import { NotificationsModule } from '../notifications/notifications.module';
import { SmsModule } from '../sms/sms.module';
import { USER_PRESENCE } from '../chat/user-presence';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { BroadcastController } from './broadcast.controller';
import { BroadcastScheduler } from './broadcast.scheduler';
import { BroadcastService } from './broadcast.service';

@Module({
  imports: [PrismaModule, ChatModule, NotificationsModule, SmsModule],
  controllers: [BroadcastController],
  providers: [
    BroadcastService,
    BroadcastScheduler,
    { provide: USER_EVENT_PUBLISHER, useExisting: ChatGateway },
    { provide: USER_PRESENCE, useExisting: ChatGateway },
  ],
})
export class BroadcastModule {}
