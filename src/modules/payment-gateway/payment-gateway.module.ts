import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrderAdvancePaymentModule } from '../order-advance-payment/order-advance-payment.module';
import { DigitalCheckoutModule } from '../digital-checkout/digital-checkout.module';
import { OrderQuoteModule } from '../order-quote/order-quote.module';
import { OnlinePaymentService } from './online-payment.service';
import { PaymentGatewayController } from './payment-gateway.controller';
import { SslcommerzClient } from './sslcommerz.client';

/* Paying online through the gateway (SSLCommerz), beside the office's bKash send money. */
@Module({
  imports: [
    PrismaModule,
    OrderAdvancePaymentModule,
    NotificationsModule,
    DigitalCheckoutModule,
    OrderQuoteModule,
  ],
  controllers: [PaymentGatewayController],
  providers: [OnlinePaymentService, SslcommerzClient],
  exports: [OnlinePaymentService],
})
export class PaymentGatewayModule {}
