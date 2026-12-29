import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { OrderPlacementModule } from '../order-placement/order-placement.module';
import { DigitalCheckoutService } from './digital-checkout.service';

/* Paying for a digital order before it is placed (docs/digital-service.md). */
@Module({
  imports: [PrismaModule, OrderPlacementModule],
  providers: [DigitalCheckoutService],
  exports: [DigitalCheckoutService],
})
export class DigitalCheckoutModule {}
