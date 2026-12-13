import {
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
import { OrderDispatchService } from './order-dispatch.service';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Order Dispatch')
@Auth()
@Controller('orders')
export class OrderDispatchController {
  constructor(private readonly dispatch: OrderDispatchService) {}

  @Post(':orderId/decline-offer')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Provider turns down the offer of a new order (the order stays open for other providers)',
  })
  decline(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: { user: { id: string; role: UserRole } },
  ) {
    return this.dispatch.declineOffer(orderId, req.user);
  }
}
