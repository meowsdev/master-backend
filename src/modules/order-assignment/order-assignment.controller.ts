import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AssignOrderDto, OrderFollowUpDto } from './dto/assign-order.dto';
import { ReassignOrderDto } from './dto/reassign-order.dto';
import { OrderReassignmentService } from '../order-dispatch/order-reassignment.service';
import { OrderAssignmentService } from './order-assignment.service';

@ApiTags('Order assignment')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.MANAGER)
@CounselorMay('canAssignOrders')
@Controller('admin/orders')
export class OrderAssignmentController {
  constructor(
    private readonly assignment: OrderAssignmentService,
    private readonly reassignment: OrderReassignmentService,
  ) {}

  @Get(':orderId/assignable-providers')
  @ApiOperation({
    summary:
      'Providers an order that nobody accepted can be sent to, with what stops each one',
  })
  list(@Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.assignment.listAssignable(orderId);
  }

  @Post(':orderId/assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Offer the order to one provider, or assign it to them at once',
  })
  assign(
    @Req() req: { user: { id: string } },
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: AssignOrderDto,
  ) {
    return this.assignment.assign(req.user, orderId, dto.providerId, dto.mode, {
      scheduledDate: dto.scheduledDate,
      timeSlot: dto.timeSlot,
    });
  }

  @Post(':orderId/follow-up')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Change an Unassigned (held) order's follow-up time with the customer",
  })
  followUp(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: OrderFollowUpDto,
  ) {
    return this.assignment.setFollowUp(orderId, dto.date, dto.slot);
  }

  @Post(':orderId/reassign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Give a running order (nobody arrived yet) to another provider; the old one is removed when it moves',
  })
  reassign(
    @Req() req: { user: { id: string; name?: string | null } },
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: ReassignOrderDto,
  ) {
    return this.reassignment.reassign(
      req.user,
      orderId,
      dto.providerId,
      dto.mode,
      dto.reason,
    );
  }

  @Get(':orderId/reassignments')
  @ApiOperation({
    summary:
      "An order's provider changes (reassignments), newest first, with any offer still waiting",
  })
  reassignments(@Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.reassignment.history(orderId);
  }
}
