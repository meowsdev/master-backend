import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { CounselorMay } from '../auth/counselor-permissions';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  ReviewManualPaymentDto,
  SubmitManualPaymentDto,
} from './dto/manual-payment.dto';
import { ManualPaymentService } from './manual-payment.service';

interface AuthenticatedRequest {
  user: { id: string; role: UserRole };
}

export class BkashNumberDto {
  @ApiProperty({ example: '01844909222' })
  @IsString()
  bkashNumber!: string;
}

/** Anyone signed in: send a bKash "send money" proof and see where it stands. */
@ApiTags('Manual payments')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('manual-payments')
export class ManualPaymentController {
  constructor(private readonly payments: ManualPaymentService) {}

  @Get('bkash-number')
  @ApiOperation({
    summary: 'The company bKash Personal number to send money to',
  })
  bkashNumber() {
    return this.payments.bkashNumber();
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Send the proof of a bKash send money (TrxID + screenshot). Nothing is paid until the office approves it.',
  })
  submit(
    @Body() dto: SubmitManualPaymentDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.payments.submit(dto, req.user);
  }

  @Get('mine')
  @ApiOperation({ summary: 'My own payments and where each one stands' })
  mine(@Req() req: AuthenticatedRequest, @Query('orderId') orderId?: string) {
    return this.payments.mine(req.user.id, orderId);
  }

  @Get('order/:orderId/receipts')
  @ApiOperation({
    summary:
      'Who took the money on this order (office staff only): the staff member who approved each online or cash payment',
  })
  receipts(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.payments.receipts(orderId, req.user);
  }
}

/** Office staff: check the bKash account, then approve or reject. */
@ApiTags('Manual payments')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@CounselorMay('canManageDues', 'canChangeOrderStatus')
@Controller('admin/manual-payments')
export class AdminManualPaymentController {
  constructor(private readonly payments: ManualPaymentService) {}

  @Get()
  @ApiOperation({ summary: 'Payments waiting to be checked (or one status)' })
  list(@Query('status') status?: string) {
    return this.payments.list(status || 'PENDING');
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'The money was found in the bKash account: run the real payment (complete the order, take the advance off the due, or clear the due)',
  })
  approve(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.payments.approve(id, req.user);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'The money was not found: nothing is paid, the payer is told why',
  })
  reject(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReviewManualPaymentDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.payments.reject(id, dto.reviewNote, req.user);
  }

  @Patch('bkash-number')
  @ApiOperation({
    summary: 'ADMIN: change the bKash number payers send money to',
  })
  setBkashNumber(
    @Body() dto: BkashNumberDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.payments.setBkashNumber(dto.bkashNumber, req.user.id);
  }
}
