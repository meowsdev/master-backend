import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ProviderTermsController, ProviderTermsPublicController } from './provider-terms.controller';
import { ProviderTermsService } from './provider-terms.service';

@Module({
  imports: [PrismaModule],
  controllers: [ProviderTermsPublicController, ProviderTermsController],
  providers: [ProviderTermsService],
  exports: [ProviderTermsService],
})
export class ProviderTermsModule {}
