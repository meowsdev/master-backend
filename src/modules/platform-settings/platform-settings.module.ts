import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { PlatformSettingsController } from './platform-settings.controller';
import { PlatformSettingsService } from './platform-settings.service';
import { CounselorPermissionsController } from './counselor-permissions.controller';
import { CounselorPermissionsService } from './counselor-permissions.service';

@Module({
  imports: [PrismaModule],
  controllers: [PlatformSettingsController, CounselorPermissionsController],
  providers: [PlatformSettingsService, CounselorPermissionsService],
  exports: [PlatformSettingsService],
})
export class PlatformSettingsModule {}
