import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { PayAdvanceDto } from './dto/pay-advance.dto';
import { OrderAdvancePaymentService } from './order-advance-payment.service';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Order Advance Payment')
@Auth()
@Controller('orders')
export class OrderAdvancePaymentController {
  constructor(private readonly advance: OrderAdvancePaymentService) {}

  @Post(':orderId/advance-payment')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Customer pays part of the bill early; the final payment is reduced by it',
  })
  pay(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: PayAdvanceDto,
    @Req() req: { user: { id: string; role: UserRole } },
  ) {
    return this.advance.pay(orderId, dto, req.user);
  }
}
