import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { LocationsModule } from '../locations/locations.module';
import { PartnerServiceAreasModule } from '../partner-service-areas/partner-service-areas.module';
import { ServiceAssigneeModule } from '../service-assignee/service-assignee.module';
import { AdminMembersController } from './admin-members.controller';
import { AdminMembersService } from './admin-members.service';

@Module({
  imports: [
    PrismaModule,
    LocationsModule,
    PartnerServiceAreasModule,
    ServiceAssigneeModule,
  ],
  controllers: [AdminMembersController],
  providers: [AdminMembersService],
})
export class AdminMembersModule {}
