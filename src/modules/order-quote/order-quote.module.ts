import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { OrderQuoteController } from './order-quote.controller';
import { OrderQuoteScheduler } from './order-quote.scheduler';
import { OrderQuoteService } from './order-quote.service';

@Module({
  imports: [PrismaModule],
  providers: [OrderQuoteService, OrderQuoteScheduler],
  controllers: [OrderQuoteController],
  exports: [OrderQuoteService],
})
export class OrderQuoteModule {}
