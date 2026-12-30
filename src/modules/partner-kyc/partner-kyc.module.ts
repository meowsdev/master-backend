import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { LocationsModule } from '../locations/locations.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PartnerServiceAreasModule } from '../partner-service-areas/partner-service-areas.module';
import { PartnerTermsModule } from '../partner-terms/partner-terms.module';
import { ServiceAssigneeModule } from '../service-assignee/service-assignee.module';
import { PartnerKycController } from './partner-kyc.controller';
import { PartnerKycService } from './partner-kyc.service';

@Module({
  imports: [
    PrismaModule,
    LocationsModule,
    PartnerTermsModule,
    NotificationsModule,
    // Step 3 of the form: the office picks a member's work areas and services on the very same pickers the
    // partner uses on their own form (owner, 2026-12-30).
    PartnerServiceAreasModule,
    ServiceAssigneeModule,
  ],
  controllers: [PartnerKycController],
  providers: [PartnerKycService],
  exports: [PartnerKycService],
})
export class PartnerKycModule {}
