import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { OrderCompletionController } from './order-completion.controller';
import { OrderCompletionService } from './order-completion.service';
import { PaymentGateway } from './payment-gateway';
import { OrderExpenseClaimModule } from '../order-expense-claim/order-expense-claim.module';

@Module({
  imports: [PrismaModule, OrderExpenseClaimModule],
  controllers: [OrderCompletionController],
  providers: [OrderCompletionService, PaymentGateway],
})
export class OrderCompletionModule {}
