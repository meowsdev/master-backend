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
import { RateClientDto } from './dto/rate-client.dto';
import { ClientRatingService } from './client-rating.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Client Rating')
@Auth()
@Controller('orders')
export class ClientRatingController {
  constructor(private readonly ratings: ClientRatingService) {}

  @Get(':orderId/client-rating')
  @ApiOperation({
    summary: "The partner's rating of this order's client, or null",
  })
  async find(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return (await this.ratings.find(orderId, req.user.id)) ?? { rating: null };
  }

  @Post(':orderId/client-rating')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Partner rates the client after a completed order (once)',
  })
  rate(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: RateClientDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.ratings.rate(orderId, dto, req.user.id);
  }
}
