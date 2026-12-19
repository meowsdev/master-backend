import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import {
  AdminSiteMetaController,
  SiteMetaController,
} from './site-meta.controller';
import { SiteMetaService } from './site-meta.service';

@Module({
  imports: [PrismaModule],
  controllers: [SiteMetaController, AdminSiteMetaController],
  providers: [SiteMetaService],
})
export class SiteMetaModule {}
