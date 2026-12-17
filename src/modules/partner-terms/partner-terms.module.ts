import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import {
  PartnerTermsController,
  PartnerTermsPublicController,
} from './partner-terms.controller';
import { PartnerTermsService } from './partner-terms.service';

@Module({
  imports: [PrismaModule],
  controllers: [PartnerTermsPublicController, PartnerTermsController],
  providers: [PartnerTermsService],
  exports: [PartnerTermsService],
})
export class PartnerTermsModule {}
