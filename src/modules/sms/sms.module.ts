import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { FastSmsGateway } from './fastsms.gateway';
import { SmsBalanceScheduler } from './sms-balance.scheduler';
import { SmsService } from './sms.service';

/**
 * The SMS gateway. Import this module and inject SmsService wherever an SMS must go out. Guide: docs/sms-gateway.md.
 * NotificationsModule is here only for the daily low-balance reminder in every admin's bell; nothing on the sending
 * path uses it.
 */
@Module({
  imports: [PrismaModule, NotificationsModule],
  providers: [SmsService, FastSmsGateway, SmsBalanceScheduler],
  exports: [SmsService],
})
export class SmsModule {}
