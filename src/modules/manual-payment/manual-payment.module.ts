import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AdminRequestsModule } from '../admin-requests/admin-requests.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrderAdvancePaymentModule } from '../order-advance-payment/order-advance-payment.module';
import { OrderCompletionModule } from '../order-completion/order-completion.module';
import { ProviderWalletModule } from '../provider-wallet/provider-wallet.module';
import {
  AdminManualPaymentController,
  ManualPaymentController,
} from './manual-payment.controller';
import { ManualPaymentService } from './manual-payment.service';

/** bKash Personal send money, checked by hand. See manual-payment.service.ts. */
@Module({
  imports: [
    PrismaModule,
    NotificationsModule,
    AdminRequestsModule,
    OrderCompletionModule,
    OrderAdvancePaymentModule,
    ProviderWalletModule,
  ],
  controllers: [ManualPaymentController, AdminManualPaymentController],
  providers: [ManualPaymentService],
})
export class ManualPaymentModule {}
