import { Module } from '@nestjs/common';
import { PartnerLevelingService } from './partner-leveling.service';
import { PartnerLevelingController } from './partner-leveling.controller';
import { PrismaModule } from '../../prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [PartnerLevelingController],
  providers: [PartnerLevelingService],
  exports: [PartnerLevelingService],
})
export class PartnerLevelingModule {}
