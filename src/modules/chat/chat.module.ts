import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatService } from './chat.service';
import { ChatBookingService } from './chat-booking.service';
import { ChatSessionService } from './chat-session.service';
import { DirectThreadService } from './direct-thread.service';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { RedisModule } from '../../redis/redis.module';
import { ChatGateway } from './chat.gateway';
import { ChatReadService } from './chat-read.service';
import { ChatController } from './chat.controller';
import { OrderConversationController } from './order-conversation.controller';
import { PushModule } from '../push/push.module';

@Module({
  imports: [
    PrismaModule,
    ConfigModule,
    JwtModule.register({}),
    RedisModule,
    // A new message also reaches the people whose app is closed (push). PushModule imports nothing back.
    PushModule,
  ],
  controllers: [ChatController, OrderConversationController],
  providers: [
    ChatService,
    ChatBookingService,
    ChatSessionService,
    DirectThreadService,
    ChatGateway,
    ChatReadService,
  ],
  exports: [
    ChatService,
    ChatBookingService,
    ChatSessionService,
    DirectThreadService,
    ChatGateway,
    ChatReadService,
  ],
})
export class ChatModule {}
