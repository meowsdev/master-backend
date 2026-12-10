import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentGateway } from '../order-completion/payment-gateway';
import { OrderAdvancePaymentController } from './order-advance-payment.controller';
import { OrderAdvancePaymentService } from './order-advance-payment.service';

@Module({
  imports: [PrismaModule, NotificationsModule],
  controllers: [OrderAdvancePaymentController],
  providers: [OrderAdvancePaymentService, PaymentGateway],
  // An approved bKash proof takes the advance off the due through it (manual-payment module).
  exports: [OrderAdvancePaymentService],
})
export class OrderAdvancePaymentModule {}
