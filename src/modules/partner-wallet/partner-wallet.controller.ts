import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { PayDueDto } from './dto/pay-due.dto';
import { PartnerWalletService } from './partner-wallet.service';
import { PartnerEarningsService } from './partner-earnings.service';
import { PartnerWithdrawalService } from './partner-withdrawal.service';
import { AdminEarningsService } from './admin-earnings.service';
import { DueReminderService } from './due-reminder.service';
import { DueCashService } from './due-cash.service';
import { DecideDueCashDto, PayDueCashDto } from './dto/due-cash.dto';
import {
  ListWithdrawalsQuery,
  MarkWithdrawalPaidDto,
  RejectWithdrawalDto,
  RequestWithdrawalDto,
  SendDueReminderDto,
} from './dto/withdrawal.dto';
import { Roles } from '../auth/decorators/roles.decorator';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Partner Wallet')
@Auth()
@Controller('partner-wallet')
export class PartnerWalletController {
  constructor(
    private readonly wallet: PartnerWalletService,
    private readonly earningsService: PartnerEarningsService,
    private readonly withdrawals: PartnerWithdrawalService,
    private readonly dueCash: DueCashService,
  ) {}

  @Get('me/earnings')
  @Roles(UserRole.PARTNER)
  @ApiOperation({
    summary:
      "The signed-in partner's earnings: totals, last 6 months and recent completed jobs",
  })
  earnings(@Req() req: AuthenticatedRequest) {
    return this.earningsService.earnings(req.user.id);
  }

  @Get('me')
  @ApiOperation({
    summary: "The signed-in partner's wallet and what they owe the platform",
  })
  summary(@Req() req: AuthenticatedRequest) {
    return this.wallet.summary(req.user.id);
  }

  @Post('me/pay-due')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pay the whole outstanding due online' })
  payDue(@Body() dto: PayDueDto, @Req() req: AuthenticatedRequest) {
    return this.wallet.payDue(req.user.id, dto.method);
  }

  @Get('me/due-cash')
  @Roles(UserRole.PARTNER)
  @ApiOperation({
    summary:
      'PARTNER: the most they can pay in cash now, who it goes to, and cash payments waiting',
  })
  myDueCash(@Req() req: AuthenticatedRequest) {
    return this.dueCash.myCash(req.user.id);
  }

  @Get('me/due-payments')
  @Roles(UserRole.PARTNER)
  @ApiOperation({
    summary:
      'PARTNER: pay history: every due payment, cash and online, newest first',
  })
  myDuePayments(@Req() req: AuthenticatedRequest) {
    return this.dueCash.myHistory(req.user.id);
  }

  @Post('me/pay-due-cash')
  @Roles(UserRole.PARTNER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'PARTNER: paid this much of the due in cash; it waits for the counselor of their latest cash order to accept',
  })
  payDueCash(@Body() dto: PayDueCashDto, @Req() req: AuthenticatedRequest) {
    return this.dueCash.pay(req.user.id, dto.amount);
  }

  @Get('me/withdrawals')
  @Roles(UserRole.PARTNER)
  @ApiOperation({
    summary: "The signed-in partner's withdrawal requests, newest first",
  })
  myWithdrawals(@Req() req: AuthenticatedRequest) {
    return this.withdrawals.listMine(req.user.id);
  }

  @Post('me/withdrawals')
  @Roles(UserRole.PARTNER)
  @ApiOperation({
    summary:
      'Ask for wallet money to be sent to bKash, Nagad or a bank account; the amount is held at once',
  })
  requestWithdrawal(
    @Body() dto: RequestWithdrawalDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.withdrawals.request(req.user.id, dto);
  }

  @Post('me/withdrawals/:withdrawalId/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.PARTNER)
  @ApiOperation({
    summary: 'Take back a pending withdrawal; the amount returns to the wallet',
  })
  cancelWithdrawal(
    @Param('withdrawalId', new ParseUUIDPipe()) withdrawalId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.withdrawals.cancel(req.user.id, withdrawalId);
  }
}

/** Staff: partners who owe (their due) and reminders to pay it. */
@ApiTags('Admin dues')
@Auth([UserRole.ADMIN, UserRole.MANAGER], 'canManageDues')
@Controller('admin/dues')
export class AdminDuesController {
  constructor(private readonly reminders: DueReminderService) {}

  @Get()
  @ApiOperation({
    summary:
      'Every partner who owes, largest due first, with when they were last reminded',
  })
  list() {
    return this.reminders.listDues();
  }

  @Get(':partnerId/reminders')
  @ApiOperation({ summary: "One partner's reminder history" })
  history(@Param('partnerId', new ParseUUIDPipe()) partnerId: string) {
    return this.reminders.history(partnerId);
  }

  @Post('remind')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Remind the chosen partners (or everyone who owes) in their Support chat and live in their app',
  })
  remind(@Body() dto: SendDueReminderDto, @Req() req: AuthenticatedRequest) {
    return this.reminders.remind(req.user.id, {
      partnerIds: dto.partnerIds,
      message: dto.message,
    });
  }
}

/** Admin: the platform's earnings (commission), what partners owe and what is owed to them. */
@ApiTags('Admin earnings')
@Auth([UserRole.ADMIN], 'canViewEarnings')
@Controller('admin/earnings')
export class AdminEarningsController {
  constructor(private readonly earnings: AdminEarningsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Platform commission totals, last 6 months, per partner, and the partner wallets',
  })
  report() {
    return this.earnings.report();
  }
}

/** Admin: partner withdrawal requests. The money is sent outside the app; here it is marked paid or rejected. */
@ApiTags('Admin withdrawals')
@Auth([UserRole.ADMIN], 'canManagePayouts')
@Controller('admin/withdrawals')
export class AdminWithdrawalsController {
  constructor(private readonly withdrawals: PartnerWithdrawalService) {}

  @Get()
  @ApiOperation({ summary: 'Withdrawal requests (pending ones oldest first)' })
  list(@Query() query: ListWithdrawalsQuery) {
    return this.withdrawals.listAll(query.status);
  }

  @Post(':withdrawalId/paid')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark a withdrawal paid with the transaction id it was sent with',
  })
  markPaid(
    @Param('withdrawalId', new ParseUUIDPipe()) withdrawalId: string,
    @Body() dto: MarkWithdrawalPaidDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.withdrawals.markPaid(
      withdrawalId,
      req.user.id,
      dto.transactionRef,
      dto.note,
    );
  }

  @Post(':withdrawalId/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reject a withdrawal; the amount returns to the wallet',
  })
  reject(
    @Param('withdrawalId', new ParseUUIDPipe()) withdrawalId: string,
    @Body() dto: RejectWithdrawalDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.withdrawals.reject(withdrawalId, req.user.id, dto.reason);
  }
}

/** Staff: partners' cash due payments; the order's counselor (or any admin) accepts or rejects them. */
@ApiTags('Admin due cash')
@Auth([UserRole.ADMIN, UserRole.COUNSELOR])
@Controller('admin/due-cash')
export class AdminDueCashController {
  constructor(private readonly dueCash: DueCashService) {}

  @Get('partner/:partnerUserId')
  @ApiOperation({ summary: "A partner's cash due payments, newest first" })
  list(
    @Param('partnerUserId', new ParseUUIDPipe()) partnerUserId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.dueCash.listForPartner(req.user, partnerUserId);
  }

  @Get('order/:orderId')
  @ApiOperation({
    summary: "An order's cash due payments (who took the cash), newest first",
  })
  listForOrder(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.dueCash.listForOrder(req.user, orderId);
  }

  @Post(':id/decide')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "The order's counselor or an admin: the cash came (the due goes down) or it did not",
  })
  decide(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: DecideDueCashDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.dueCash.decide(req.user, id, dto.isReceived, dto.note);
  }
}
