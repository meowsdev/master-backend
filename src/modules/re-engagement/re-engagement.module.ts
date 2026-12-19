import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { SmsModule } from '../sms/sms.module';
import { OrderCreatedSmsService } from './order-created-sms.service';

/**
 * Reaching people the app cannot reach. Today that is one thing: a client whose order exists but who has no way of
 * seeing it, told once by SMS (order-created-sms.service.ts). It only reads tables and sends; it changes no order,
 * no payment and no chat, so it can be switched off by taking ORDER_CREATED out of SMS_ALLOWED_PURPOSES.
 */
@Module({
  imports: [PrismaModule, SmsModule],
  providers: [OrderCreatedSmsService],
  exports: [OrderCreatedSmsService],
})
export class ReEngagementModule {}
