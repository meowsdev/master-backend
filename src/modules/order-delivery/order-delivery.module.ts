import { forwardRef, Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrderCompletionModule } from '../order-completion/order-completion.module';
import { OrderDeliveryController } from './order-delivery.controller';
import { OrderDeliveryScheduler } from './order-delivery.scheduler';
import { OrderDeliveryService } from './order-delivery.service';

/**
 * A digital order's delivery links, locked until the order is paid (owner, 2026-12-12).
 * Digital orders only; Home & Field never reaches it.
 */
@Module({
  imports: [
    PrismaModule,
    NotificationsModule,
    // Sending the work asks the client to pay, through the completion service (and that module imports this one).
    forwardRef(() => OrderCompletionModule),
  ],
  controllers: [OrderDeliveryController],
  providers: [OrderDeliveryService, OrderDeliveryScheduler],
  exports: [OrderDeliveryService],
})
export class OrderDeliveryModule {}
