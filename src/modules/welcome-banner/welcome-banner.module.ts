import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import {
  AdminWelcomeBannerController,
  WelcomeBannerController,
} from './welcome-banner.controller';
import { WelcomeBannerService } from './welcome-banner.service';

@Module({
  imports: [PrismaModule],
  controllers: [WelcomeBannerController, AdminWelcomeBannerController],
  providers: [WelcomeBannerService],
})
export class WelcomeBannerModule {}
