import { Module } from '@nestjs/common';
import { ServicesService } from './services.service';
import { PartnerDiscoveryService } from './partner-discovery.service';
import { CategoryController } from './controllers/category.controller';
import { ServiceController } from './controllers/service.controller';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatModule } from '../chat/chat.module';
import { ChatGateway } from '../chat/chat.gateway';
import { USER_PRESENCE } from '../chat/user-presence';

@Module({
  // ChatModule only for the socket gateway's presence ("who is online now"), which the partner directory puts
  // at the top of its list. ChatModule imports nothing back, so there is no cycle.
  imports: [PrismaModule, ChatModule],
  providers: [
    ServicesService,
    PartnerDiscoveryService,
    { provide: USER_PRESENCE, useExisting: ChatGateway },
  ],
  controllers: [CategoryController, ServiceController],
  exports: [ServicesService, PartnerDiscoveryService],
})
export class ServiceModule {}
