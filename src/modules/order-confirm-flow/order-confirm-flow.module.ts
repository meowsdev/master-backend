import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { OrderConfirmFlowController } from './order-confirm-flow.controller';
import { OrderConfirmFlowService } from './order-confirm-flow.service';

/** The advance offer and the notice a client sees right after confirming an order (owner, 2026-12-17). */
@Module({
  imports: [PrismaModule],
  controllers: [OrderConfirmFlowController],
  providers: [OrderConfirmFlowService],
  exports: [OrderConfirmFlowService],
})
export class OrderConfirmFlowModule {}
