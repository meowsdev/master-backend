import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatGateway } from '../chat/chat.gateway';
import { ChatModule } from '../chat/chat.module';
import { PaymentGateway } from '../order-completion/payment-gateway';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import { AdminRequestsModule } from '../admin-requests/admin-requests.module';
import {
  AdminDueCashController,
  AdminDuesController,
  AdminEarningsController,
  AdminWithdrawalsController,
  PartnerWalletController,
} from './partner-wallet.controller';
import { DueCashService } from './due-cash.service';
import { PartnerWalletService } from './partner-wallet.service';
import { PartnerEarningsService } from './partner-earnings.service';
import { PartnerWithdrawalService } from './partner-withdrawal.service';
import { AdminEarningsService } from './admin-earnings.service';
import { DueReminderService } from './due-reminder.service';
import { DueReminderScheduler } from './due-reminder.scheduler';

@Module({
  imports: [PrismaModule, ChatModule, AdminRequestsModule],
  controllers: [
    PartnerWalletController,
    AdminWithdrawalsController,
    AdminEarningsController,
    AdminDuesController,
    AdminDueCashController,
  ],
  providers: [
    PartnerWalletService,
    DueCashService,
    PartnerEarningsService,
    PartnerWithdrawalService,
    AdminEarningsService,
    DueReminderService,
    DueReminderScheduler,
    PaymentGateway,
    // Reminders reach the partner's open app through the chat socket, like order offers.
    { provide: USER_EVENT_PUBLISHER, useExisting: ChatGateway },
  ],
  // An approved bKash proof clears a partner's due through it (manual-payment module).
  exports: [PartnerWalletService],
})
export class PartnerWalletModule {}
