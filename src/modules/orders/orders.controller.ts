import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CreateCustomOrderDto } from './dto/create-custom-order.dto';
import { SetOrderHoldDto } from './dto/set-order-hold.dto';
import { ChangeOrderStatusDto } from './dto/change-order-status.dto';
import { RejectStatusRequestDto } from './dto/reject-status-request.dto';
import { ApproveStatusRequestDto } from './dto/approve-status-request.dto';
import { OrderFollowUpDto } from '../order-assignment/dto/assign-order.dto';
import {
  UpdateOrderDto,
  UpdateOrderStatusDto,
} from './dto/update-order-status.dto';
import { OrderViewInterceptor } from './order-view';
import { OrdersService } from './orders.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';
import { PageQueryDto } from '../../common/pagination';

@ApiTags('Orders')
@Auth()
@UseInterceptors(OrderViewInterceptor)
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create order with auto skill-matched provider' })
  create(
    @Body() data: CreateCustomOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordersService.create(data, req.user);
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get orders filtered by user role',
    description:
      'Send nothing for the full list, as before. Send limit (and cursor = the createdAt of the last order already shown) to read it a page at a time.',
  })
  findAll(@Req() req: AuthenticatedRequest, @Query() page: PageQueryDto) {
    return this.ordersService.findAllForUser(req.user, page);
  }

  @Get('provider/:providerId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get orders by provider profile' })
  findByProvider(@Param('providerId', new ParseUUIDPipe()) providerId: string, @Req() req: AuthenticatedRequest) {
    return this.ordersService.findByProviderForUser(providerId, req.user);
  }

  @Get('customer/:customerId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get orders by customer profile' })
  findByCustomer(@Param('customerId', new ParseUUIDPipe()) customerId: string, @Req() req: AuthenticatedRequest) {
    return this.ordersService.findByCustomerForUser(customerId, req.user);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get order by id' })
  findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordersService.findOneForUser(id, req.user);
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update order' })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: UpdateOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordersService.update(id, data, req.user);
  }

  @Patch(':id/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update order status' })
  updateStatus(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: UpdateOrderStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordersService.updateStatusForUser(id, data, req.user);
  }

  @Patch(':id/hold')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Hold (with a reason) or resume a running order: its technician, provider or an admin' })
  setHold(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: SetOrderHoldDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordersService.setHold(id, data, req.user);
  }

  @Patch(':id/status-change')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "The order's status box: a new status or hold / resume, always with a reason (logged)" })
  changeStatus(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: ChangeOrderStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordersService.changeStatus(id, data, req.user);
  }

  @Patch(':id/follow-up')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Move a held running order's follow-up with the customer: its provider, technician or hold staff" })
  setFollowUp(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: OrderFollowUpDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordersService.setHoldFollowUp(id, data, req.user);
  }

  @Get(':id/status-log')
  @ApiOperation({ summary: "Who changed the order's status and why, newest first" })
  statusLog(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: AuthenticatedRequest) {
    return this.ordersService.getStatusLog(id, req.user);
  }

  @Get(':id/status-requests')
  @ApiOperation({ summary: "Hold / cancel requests of an order (its provider, technician and staff; not the customer)" })
  statusRequests(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: AuthenticatedRequest) {
    return this.ordersService.getStatusRequests(id, req.user);
  }

  @Patch('status-requests/:requestId/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "ADMIN: carry out a provider's / technician's hold or cancel request, optionally with the payment / costs corrected" })
  approveStatusRequest(
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() data: ApproveStatusRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordersService.approveStatusRequest(requestId, req.user, data ?? {});
  }

  @Patch('status-requests/:requestId/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "ADMIN: turn down a provider's / technician's hold or cancel request, with a note" })
  rejectStatusRequest(
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Body() data: RejectStatusRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ordersService.rejectStatusRequest(requestId, data.note, req.user);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete order' })
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.ordersService.remove(id);
  }

  @Patch(':id/accept-price')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept price' })
  acceptPrice(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.ordersService.acceptPrice(id);
  }

  @Patch(':id/reject-price')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject price' })
  rejectPrice(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.ordersService.rejectPrice(id);
  }
}
