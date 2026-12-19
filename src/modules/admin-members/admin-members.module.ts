import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatModule } from '../chat/chat.module';
import { ChatGateway } from '../chat/chat.gateway';
import { USER_PRESENCE } from '../chat/user-presence';
import { LocationsModule } from '../locations/locations.module';
import { PartnerServiceAreasModule } from '../partner-service-areas/partner-service-areas.module';
import { ServiceAssigneeModule } from '../service-assignee/service-assignee.module';
import { AdminMembersController } from './admin-members.controller';
import { AdminMembersService } from './admin-members.service';

@Module({
  imports: [
    PrismaModule,
    ChatModule,
    LocationsModule,
    PartnerServiceAreasModule,
    ServiceAssigneeModule,
  ],
  controllers: [AdminMembersController],
  providers: [
    AdminMembersService,
    { provide: USER_PRESENCE, useExisting: ChatGateway },
  ],
})
export class AdminMembersModule {}
