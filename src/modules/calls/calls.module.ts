import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatModule } from '../chat/chat.module';
import { SupportChatModule } from '../support-chat/support-chat.module';
import { CallController } from './call.controller';
import { CallGateway } from './call.gateway';
import { CallService } from './call.service';
import { CALL_SCOPE_RESOLVERS, CallScopeResolver } from './call.types';
import { OrderCallScope } from './scopes/order-call.scope';
import { SupportCallScope } from './scopes/support-call.scope';
import { DirectChatCallScope } from './scopes/direct-chat-call.scope';

/*
 * Voice / video calls. To allow calls somewhere new: write a CallScopeResolver in ./scopes, add it to the partners
 * and to the factory below, and add its name to CALL_SCOPES (docs/calls.md, "Add calls to a new place").
 *
 * ChatModule is imported only so its gateway (which logs sockets in) is created before this one on /chat.
 */
@Module({
  imports: [PrismaModule, ChatModule, SupportChatModule],
  controllers: [CallController],
  providers: [
    OrderCallScope,
    SupportCallScope,
    DirectChatCallScope,
    {
      provide: CALL_SCOPE_RESOLVERS,
      useFactory: (...resolvers: CallScopeResolver[]) => resolvers,
      inject: [OrderCallScope, SupportCallScope, DirectChatCallScope],
    },
    CallService,
    CallGateway,
  ],
  exports: [CallService],
})
export class CallsModule {}
