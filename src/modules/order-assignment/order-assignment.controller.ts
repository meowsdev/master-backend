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
  } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { AssignOrderDto, OrderFollowUpDto } from './dto/assign-order.dto';
import { ReassignOrderDto } from './dto/reassign-order.dto';
import { OrderReassignmentService } from '../order-dispatch/order-reassignment.service';
import { OrderAssignmentService } from './order-assignment.service';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Order assignment')
@Auth([UserRole.ADMIN, UserRole.MANAGER], 'canAssignOrders')
@Controller('admin/orders')
export class OrderAssignmentController {
  constructor(
    private readonly assignment: OrderAssignmentService,
    private readonly reassignment: OrderReassignmentService,
  ) {}

  @Get(':orderId/assignable-partners')
  @ApiOperation({
    summary:
      'Partners an order that nobody accepted can be sent to, with what stops each one',
  })
  list(@Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.assignment.listAssignable(orderId);
  }

  @Post(':orderId/assign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Offer the order to one partner, or assign it to them at once',
  })
  assign(
    @Req() req: { user: { id: string } },
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: AssignOrderDto,
  ) {
    return this.assignment.assign(req.user, orderId, dto.partnerId, dto.mode, {
      scheduledDate: dto.scheduledDate,
      timeSlot: dto.timeSlot,
    });
  }

  @Post(':orderId/follow-up')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Change an Unassigned (held) order's follow-up time with the client",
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
      'Give a running order (nobody arrived yet) to another partner; the old one is removed when it moves',
  })
  reassign(
    @Req() req: { user: { id: string; name?: string | null } },
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: ReassignOrderDto,
  ) {
    return this.reassignment.reassign(
      req.user,
      orderId,
      dto.partnerId,
      dto.mode,
      dto.reason,
    );
  }

  @Get(':orderId/reassignments')
  @ApiOperation({
    summary:
      "An order's partner changes (reassignments), newest first, with any offer still waiting",
  })
  reassignments(@Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.reassignment.history(orderId);
  }
}
