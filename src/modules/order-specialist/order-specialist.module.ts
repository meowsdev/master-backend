import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ChatGateway } from '../chat/chat.gateway';
import { ChatModule } from '../chat/chat.module';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { OrderSpecialistController } from './order-specialist.controller';
import { OrderSpecialistService } from './order-specialist.service';

@Module({
  imports: [PrismaModule, ChatModule, NotificationsModule],
  controllers: [OrderSpecialistController],
  // The specialists' open apps hear about a new or removed job at once.
  providers: [
    OrderSpecialistService,
    { provide: USER_EVENT_PUBLISHER, useExisting: ChatGateway },
  ],
})
export class OrderSpecialistModule {}
