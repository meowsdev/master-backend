import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import {
  AdminCompanyProfileController,
  CompanyProfileController,
} from './company-profile.controller';
import { CompanyProfileService } from './company-profile.service';

@Module({
  imports: [PrismaModule],
  controllers: [CompanyProfileController, AdminCompanyProfileController],
  providers: [CompanyProfileService],
})
export class CompanyProfileModule {}
