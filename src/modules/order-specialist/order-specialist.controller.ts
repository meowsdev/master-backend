import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
  } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { SetOrderSpecialistDto } from './dto/set-order-specialist.dto';
import { OrderSpecialistService } from './order-specialist.service';
import { Auth } from '../auth/decorators/auth.decorator';

type AuthenticatedRequest = { user: { id: string; role: UserRole } };

@ApiTags('Order specialist')
@Auth([UserRole.PARTNER, UserRole.ADMIN], 'canManageSpecialists')
@Controller('orders/:orderId/specialist')
export class OrderSpecialistController {
  constructor(private readonly specialists: OrderSpecialistService) {}

  @Get()
  @ApiOperation({
    summary: "The partner's own specialists that can be put on this order",
  })
  list(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
  ) {
    return this.specialists.listForOrder(req.user, orderId);
  }

  @Put()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Put one of the partner's specialists on this order, or take the specialist off (null)",
  })
  set(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: SetOrderSpecialistDto,
  ) {
    return this.specialists.setSpecialist(req.user, orderId, dto.specialistId);
  }
}
