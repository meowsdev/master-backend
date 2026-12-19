import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CreateExtraChargeDto } from './dto/create-extra-charge.dto';
import { OrderExtraChargeService } from './order-extra-charge.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Order Extra Charges')
@Auth()
@Controller('orders')
export class OrderExtraChargeController {
  constructor(private readonly extraCharges: OrderExtraChargeService) {}

  @Post(':orderId/extra-charges')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Partner asks the client to approve extra charges' })
  request(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: CreateExtraChargeDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.extraCharges.request(orderId, dto, req.user);
  }

  @Get(':orderId/extra-charges')
  @ApiOperation({
    summary:
      'Extra-charge requests of an order (client and assigned partner only)',
  })
  list(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.extraCharges.list(orderId, req.user);
  }

  @Patch('extra-charges/:requestId/approve')
  @ApiOperation({
    summary: 'Client approves: the amount is added to the order price',
  })
  approve(
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.extraCharges.respond(requestId, 'APPROVED', req.user);
  }

  @Patch('extra-charges/:requestId/reject')
  @ApiOperation({ summary: 'Client rejects: the order price is unchanged' })
  reject(
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.extraCharges.respond(requestId, 'REJECTED', req.user);
  }
}
