import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatModule } from '../chat/chat.module';
import { ChatGateway } from '../chat/chat.gateway';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { USER_PRESENCE } from '../chat/user-presence';
import { PushModule } from '../push/push.module';
import { SupportChatController } from './support-chat.controller';
import { SupportChatService } from './support-chat.service';

@Module({
  imports: [PrismaModule, ChatModule, PushModule],
  controllers: [SupportChatController],
  providers: [
    SupportChatService,
    { provide: USER_EVENT_PUBLISHER, useExisting: ChatGateway },
    { provide: USER_PRESENCE, useExisting: ChatGateway },
  ],
  // The call system saves support calls' history lines through it.
  exports: [SupportChatService],
})
export class SupportChatModule {}
