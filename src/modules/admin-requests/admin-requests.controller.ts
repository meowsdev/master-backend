import { Controller, Get, UseGuards } from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminRequestAlertsService } from './admin-request-alerts.service';

/** Admin only: what waits for an answer (the rail's red counts) and the approvals list. */
@ApiTags('Admin requests')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@CounselorMay('canChangeOrderStatus', 'canManagePayouts', 'canReviewExpenses')
@Controller('admin/requests')
export class AdminRequestsController {
  constructor(private readonly alerts: AdminRequestAlertsService) {}

  @Get('counts')
  @ApiOperation({
    summary:
      'Waiting requests: Work Complete / Hold / Cancel, withdrawals, costs',
  })
  counts() {
    return this.alerts.counts();
  }

  @Get('pending')
  @ApiOperation({
    summary:
      'Every waiting Work Complete / Hold / Cancel request and cost claim, oldest first',
  })
  pending() {
    return this.alerts.pendingList();
  }
}
