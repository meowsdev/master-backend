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
  Req,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import {
  ApproveExpenseClaimDto,
  RejectExpenseClaimDto,
  SubmitExpenseClaimDto,
} from './dto/expense-claim.dto';
import { OrderExpenseClaimService } from './order-expense-claim.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Order Expense Claims')
@Auth()
@Controller('orders')
export class OrderExpenseClaimController {
  constructor(private readonly claims: OrderExpenseClaimService) {}

  @Post(':orderId/expense-claims')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Partner / specialist sends the parts and costs of a finished job for admin review',
  })
  submit(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: SubmitExpenseClaimDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.claims.submit(orderId, dto, req.user);
  }

  @Get(':orderId/expense-claims/status')
  @ApiOperation({
    summary:
      'Whether costs can be sent now (once per billing: the job, then each revision that billed extra work)',
  })
  status(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.claims.status(orderId, req.user);
  }

  @Get(':orderId/expense-claims')
  @ApiOperation({
    summary: "An order's cost claims (its partner / specialist and staff)",
  })
  list(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.claims.list(orderId, req.user);
  }

  @CounselorMay('canReviewExpenses')
  @Patch('expense-claims/:claimId/approve')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Admin approves with reviewed amounts; commission is worked out on (total - costs)',
  })
  approve(
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() dto: ApproveExpenseClaimDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.claims.approve(claimId, dto, req.user);
  }

  @CounselorMay('canReviewExpenses')
  @Patch('expense-claims/:claimId/reject')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Admin sends it back to the partner, with a note and optionally the amounts they think are right',
  })
  reject(
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() dto: RejectExpenseClaimDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.claims.reject(claimId, dto, req.user);
  }

  @Patch('expense-claims/:claimId/partner-accept')
  @Roles(UserRole.PARTNER)
  @ApiOperation({
    summary:
      'Partner accepts the costs (amounts may change) and sends them to an admin',
  })
  partnerAccept(
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() dto: ApproveExpenseClaimDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.claims.partnerAccept(claimId, dto, req.user);
  }

  @Patch('expense-claims/:claimId/partner-return')
  @Roles(UserRole.PARTNER)
  @ApiOperation({
    summary: "Partner sends the specialist's costs back to them with a note",
  })
  partnerReturn(
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() dto: RejectExpenseClaimDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.claims.partnerReturn(claimId, dto.note, req.user);
  }

  @Patch('expense-claims/:claimId/resubmit')
  @Roles(UserRole.SPECIALIST)
  @ApiOperation({
    summary:
      'Specialist changes the costs the partner sent back and sends them again',
  })
  resubmit(
    @Param('claimId', new ParseUUIDPipe()) claimId: string,
    @Body() dto: SubmitExpenseClaimDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.claims.resubmit(claimId, dto, req.user);
  }
}
