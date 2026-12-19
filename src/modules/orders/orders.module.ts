import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { OrderDispatchModule } from '../order-dispatch/order-dispatch.module';
import { OrderExpenseClaimModule } from '../order-expense-claim/order-expense-claim.module';
import { OrderCompletionModule } from '../order-completion/order-completion.module';
import { AdminRequestsModule } from '../admin-requests/admin-requests.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrderCounselorModule } from '../order-counselor/order-counselor.module';
import { ReEngagementModule } from '../re-engagement/re-engagement.module';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { OrderAutoApproveScheduler } from './order-auto-approve.scheduler';
import { HoldFollowUpScheduler } from './hold-follow-up.scheduler';

@Module({
  imports: [
    PrismaModule,
    OrderDispatchModule,
    OrderExpenseClaimModule,
    OrderCompletionModule,
    AdminRequestsModule,
    OrderCounselorModule,
    NotificationsModule,
    ReEngagementModule,
  ],
  controllers: [OrdersController],
  providers: [OrdersService, OrderAutoApproveScheduler, HoldFollowUpScheduler],
  exports: [OrdersService],
})
export class OrdersModule {}
