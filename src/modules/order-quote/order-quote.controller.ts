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
import { CreateOrderQuoteDto } from './dto/create-order-quote.dto';
import { OrderQuoteService } from './order-quote.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Order Quotes')
@Auth()
@Controller('orders')
export class OrderQuoteController {
  constructor(private readonly quotes: OrderQuoteService) {}

  @Post(':orderId/quotes')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Partner sends the price of a custom order after the visit',
  })
  send(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: CreateOrderQuoteDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotes.send(orderId, dto, req.user);
  }

  @Get(':orderId/quotes')
  @ApiOperation({
    summary:
      'Prices sent for a custom order (its client, partner and staff)',
  })
  list(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotes.list(orderId, req.user);
  }

  @Patch('quotes/:quoteId/accept')
  @ApiOperation({
    summary: 'Client accepts: the quote becomes the order price',
  })
  accept(
    @Param('quoteId', new ParseUUIDPipe()) quoteId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotes.respond(quoteId, 'ACCEPTED', req.user);
  }

  @Patch('quotes/:quoteId/reject')
  @ApiOperation({
    summary: 'Client rejects: the order is cancelled, nothing to pay',
  })
  reject(
    @Param('quoteId', new ParseUUIDPipe()) quoteId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotes.respond(quoteId, 'REJECTED', req.user);
  }
}
