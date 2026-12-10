import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import {
  AdminPunctualityController,
  OrderTimingController,
} from './order-timing.controller';
import { OrderTimingScheduler } from './order-timing.scheduler';
import { OrderTimingService } from './order-timing.service';

@Module({
  imports: [PrismaModule, NotificationsModule],
  providers: [OrderTimingService, OrderTimingScheduler],
  controllers: [OrderTimingController, AdminPunctualityController],
  exports: [OrderTimingService],
})
export class OrderTimingModule {}
