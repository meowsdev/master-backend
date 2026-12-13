import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { LocationsModule } from '../locations/locations.module';
import { PartnerServiceAreasController } from './partner-service-areas.controller';
import { PartnerServiceAreasService } from './partner-service-areas.service';

@Module({
  imports: [PrismaModule, LocationsModule],
  controllers: [PartnerServiceAreasController],
  providers: [PartnerServiceAreasService],
  // Admins set a partner's areas too (admin-members).
  exports: [PartnerServiceAreasService],
})
export class PartnerServiceAreasModule {}
