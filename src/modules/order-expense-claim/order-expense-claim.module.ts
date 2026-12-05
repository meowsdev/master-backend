import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { AdminRequestsModule } from '../admin-requests/admin-requests.module';
import { OrderExpenseClaimController } from './order-expense-claim.controller';
import { OrderExpenseClaimService } from './order-expense-claim.service';

@Module({
  imports: [PrismaModule, AdminRequestsModule],
  controllers: [OrderExpenseClaimController],
  providers: [OrderExpenseClaimService],
  exports: [OrderExpenseClaimService],
})
export class OrderExpenseClaimModule {}
