import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { FastSmsGateway } from './fastsms.gateway';
import { SmsBalanceScheduler } from './sms-balance.scheduler';
import { SmsService } from './sms.service';

/** The SMS gateway. Import this module and inject SmsService wherever an SMS must go out. Guide: docs/sms-gateway.md. */
@Module({
  imports: [PrismaModule],
  providers: [SmsService, FastSmsGateway, SmsBalanceScheduler],
  exports: [SmsService],
})
export class SmsModule {}
