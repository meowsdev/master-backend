import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  HandoverOrderDto,
  SetCounselorPausedDto,
} from './dto/order-counselor.dto';
import { OrderCounselorService } from './order-counselor.service';

type AuthenticatedRequest = { user: { id: string; role: UserRole } };

const ORDER_STAFF = [
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.SUPPORT,
  UserRole.HR,
  UserRole.COUNSELOR,
];

@ApiTags('Order counselors')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class OrderCounselorController {
  constructor(private readonly counselors: OrderCounselorService) {}

  @Get('admin/order-counselors')
  @Roles(...ORDER_STAFF)
  @ApiOperation({
    summary: 'Every counselor with their running order count and pause switch',
  })
  list() {
    return this.counselors.list();
  }

  @Patch('admin/order-counselors/:userId')
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin: stop or restart new orders for one counselor',
  })
  setPaused(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: SetCounselorPausedDto,
  ) {
    return this.counselors.setPaused(userId, dto.isPaused);
  }

  @Get('orders/:orderId/counselor-history')
  @Roles(...ORDER_STAFF)
  @ApiOperation({
    summary: "Who held this order's counselor seat, newest first",
  })
  history(@Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.counselors.history(orderId);
  }

  @Put('orders/:orderId/counselor')
  @Roles(...ORDER_STAFF)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Hand the order to another counselor (admin, manager; counselor with the switch on)',
  })
  handover(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: HandoverOrderDto,
  ) {
    return this.counselors.handover(
      orderId,
      dto.counselorId,
      req.user,
      dto.reason,
    );
  }
}
