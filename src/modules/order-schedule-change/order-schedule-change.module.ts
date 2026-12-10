import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrderScheduleChangeController } from './order-schedule-change.controller';
import { OrderScheduleChangeScheduler } from './order-schedule-change.scheduler';
import { OrderScheduleChangeService } from './order-schedule-change.service';

/** Changing an order's visit day / time, with the other side's approval (owner, 2026-12-10). */
@Module({
  imports: [PrismaModule, NotificationsModule],
  controllers: [OrderScheduleChangeController],
  providers: [OrderScheduleChangeService, OrderScheduleChangeScheduler],
  exports: [OrderScheduleChangeService],
})
export class OrderScheduleChangeModule {}
