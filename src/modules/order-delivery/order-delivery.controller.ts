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
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AddOrderDeliveryDto } from './dto/order-delivery.dto';
import { OrderDeliveryService } from './order-delivery.service';

interface AuthenticatedRequest {
  user: { id: string; role: UserRole };
}

@ApiTags('Order delivery')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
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
