import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ClientRetentionController } from './client-retention.controller';
import { ClientRetentionService } from './client-retention.service';

@Module({
  imports: [PrismaModule],
  controllers: [ClientRetentionController],
  providers: [ClientRetentionService],
  exports: [ClientRetentionService],
})
export class ClientRetentionModule {}
