import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import {
  SitePagesAdminController,
  SitePagesController,
} from './site-pages.controller';
import { SitePagesService } from './site-pages.service';

@Module({
  imports: [PrismaModule],
  controllers: [SitePagesController, SitePagesAdminController],
  providers: [SitePagesService],
})
export class SitePagesModule {}
