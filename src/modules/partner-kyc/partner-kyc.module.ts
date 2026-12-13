import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { LocationsModule } from '../locations/locations.module';
import { PartnerTermsModule } from '../partner-terms/partner-terms.module';
import { PartnerKycController } from './partner-kyc.controller';
import { PartnerKycService } from './partner-kyc.service';

@Module({
  imports: [PrismaModule, LocationsModule, PartnerTermsModule],
  controllers: [PartnerKycController],
  providers: [PartnerKycService],
  exports: [PartnerKycService],
})
export class PartnerKycModule {}
