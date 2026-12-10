import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrderQuoteController } from './order-quote.controller';
import { OrderQuoteScheduler } from './order-quote.scheduler';
import { OrderQuoteService } from './order-quote.service';

@Module({
  imports: [PrismaModule, NotificationsModule],
  providers: [OrderQuoteService, OrderQuoteScheduler],
  controllers: [OrderQuoteController],
  exports: [OrderQuoteService],
})
export class OrderQuoteModule {}
