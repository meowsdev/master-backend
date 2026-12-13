import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { LocationsModule } from '../locations/locations.module';
import { SpecialistProfileController } from './specialist-profile.controller';
import { SpecialistProfileService } from './specialist-profile.service';

@Module({
  imports: [PrismaModule, LocationsModule],
  controllers: [SpecialistProfileController],
  providers: [SpecialistProfileService],
  exports: [SpecialistProfileService],
})
export class SpecialistProfileModule {}
