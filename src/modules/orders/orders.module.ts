import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { OrderDispatchModule } from '../order-dispatch/order-dispatch.module';
import { OrderExpenseClaimModule } from '../order-expense-claim/order-expense-claim.module';
import { OrderCompletionModule } from '../order-completion/order-completion.module';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { OrderAutoApproveScheduler } from './order-auto-approve.scheduler';

@Module({
  imports: [PrismaModule, OrderDispatchModule, OrderExpenseClaimModule, OrderCompletionModule],
  controllers: [OrdersController],
  providers: [OrdersService, OrderAutoApproveScheduler],
  exports: [OrdersService],
})
export class OrdersModule {}
