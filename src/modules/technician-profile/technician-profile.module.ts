import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { LocationsModule } from '../locations/locations.module';
import { TechnicianProfileController } from './technician-profile.controller';
import { TechnicianProfileService } from './technician-profile.service';

@Module({
  imports: [PrismaModule, LocationsModule],
  controllers: [TechnicianProfileController],
  providers: [TechnicianProfileService],
  exports: [TechnicianProfileService],
})
export class TechnicianProfileModule {}
