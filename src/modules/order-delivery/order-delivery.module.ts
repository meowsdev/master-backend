import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrderDeliveryController } from './order-delivery.controller';
import { OrderDeliveryService } from './order-delivery.service';

/**
 * A digital order's delivery links, locked until the order is paid (owner, 2026-12-12).
 * Digital orders only; Home & Field never reaches it.
 */
@Module({
  imports: [PrismaModule, NotificationsModule],
  controllers: [OrderDeliveryController],
  providers: [OrderDeliveryService],
  exports: [OrderDeliveryService],
})
export class OrderDeliveryModule {}
