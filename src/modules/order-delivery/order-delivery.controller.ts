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
import { AddOrderDeliveryDto } from './dto/order-delivery.dto';
import { OrderDeliveryService } from './order-delivery.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Order delivery')
@Auth()
@Controller('orders')
export class OrderDeliveryController {
  constructor(private readonly delivery: OrderDeliveryService) {}

  @Get(':orderId/deliveries')
  @ApiOperation({
    summary:
      "A digital order's delivered links, newest first. The customer sees the links only once the order is paid.",
  })
  list(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.delivery.list(orderId, req.user);
  }

  @Post(':orderId/deliveries')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Hand the finished digital work over as a link (the order\'s provider / technician, or staff)',
  })
  add(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: AddOrderDeliveryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.delivery.add(orderId, dto, req.user);
  }
}
