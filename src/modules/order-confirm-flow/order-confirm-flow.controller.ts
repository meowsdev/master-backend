import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { AuthenticatedRequest } from '../../common/actor';
import { SaveOrderConfirmNoticeDto } from './dto/order-confirm-flow.dto';
import { OrderConfirmFlowService } from './order-confirm-flow.service';

/*
 * What the client sees right after confirming an order: the advance offer and the notice they agree to
 * (owner, 2026-12-17). The order is already saved before any of this is called.
 */
@ApiTags('Order confirm flow')
@Auth()
@Controller('order-confirm-flow')
export class OrderConfirmFlowController {
  constructor(private readonly flow: OrderConfirmFlowService) {}

  @Get('notice')
  @ApiOperation({
    summary:
      'The words of the advance panel and the notice, as an admin wrote them (anyone signed in)',
  })
  notice() {
    return this.flow.notice();
  }

  @Get('orders/:orderId/advance-offer')
  @Roles(UserRole.CLIENT)
  @ApiOperation({
    summary:
      "CLIENT: what their own order's advance panel should offer (and whether anything may be paid at all)",
  })
  offer(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.flow.offer(orderId, req.user.id);
  }

  @Get('advance-reminder')
  @Roles(UserRole.CLIENT)
  @ApiOperation({
    summary:
      'CLIENT: the running order of theirs to ask about paying when they open the app, or null',
  })
  reminder(@Req() req: AuthenticatedRequest) {
    return this.flow.runningOrderToRemind(req.user.id);
  }

  @Post('orders/:orderId/agree')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.CLIENT)
  @ApiOperation({
    summary: 'CLIENT: agrees to the notice shown after confirming their order',
  })
  agree(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.flow.agreeToNotice(orderId, req.user.id);
  }

  @Get('settings')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'ADMIN: the words of both panels and the amounts for an order with no price yet',
  })
  settings() {
    return this.flow.settings();
  }

  @Put('settings')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'ADMIN: save them' })
  saveSettings(
    @Body() dto: SaveOrderConfirmNoticeDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.flow.saveSettings(dto, req.user.id);
  }
}
