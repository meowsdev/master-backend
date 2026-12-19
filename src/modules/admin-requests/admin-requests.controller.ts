import { Controller, Get, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { AdminRequestAlertsService } from './admin-request-alerts.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

/** Admin only: what waits for an answer (the rail's red counts) and the approvals list. */
@ApiTags('Admin requests')
@Auth(
  [UserRole.ADMIN],
  'canChangeOrderStatus',
  'canManagePayouts',
  'canReviewExpenses',
)
@Controller('admin/requests')
export class AdminRequestsController {
  constructor(private readonly alerts: AdminRequestAlertsService) {}

  @Get('counts')
  @ApiOperation({
    summary:
      'Waiting requests: Work Complete / Hold / Cancel, withdrawals, costs',
  })
  counts(@Req() req: AuthenticatedRequest) {
    return this.alerts.counts(req.user);
  }

  @Get('pending')
  @ApiOperation({
    summary:
      'Every waiting Work Complete / Hold / Cancel request, cost claim and cash due payment, oldest first',
  })
  pending(@Req() req: AuthenticatedRequest) {
    return this.alerts.pendingList(req.user);
  }
}
