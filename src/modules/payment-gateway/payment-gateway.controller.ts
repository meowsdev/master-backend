import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { UserRole } from '@prisma/client';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import type { AuthenticatedRequest } from '../../common/actor';
import { StartOnlinePaymentDto } from './dto/start-online-payment.dto';
import { DigitalCheckoutDto } from '../digital-checkout/dto/digital-checkout.dto';
import { DigitalCheckoutService } from '../digital-checkout/digital-checkout.service';
import { OnlinePaymentService } from './online-payment.service';

/** What the gateway posts back to us. Only tran_id, val_id and status are read. */
interface GatewayCallbackBody {
  tran_id?: string;
  val_id?: string;
  status?: string;
  error?: string;
}

const text = (value: unknown) =>
  typeof value === 'string' ? value.trim() : '';

/*
 * Paying online through the gateway (SSLCommerz). Three kinds of route:
 *  - the client's own: start a payment, and ask how one ended;
 *  - the gateway's: its IPN and the three addresses it sends the browser back to. These carry no login — anyone
 *    can open them — so nothing they say is believed: the money is counted only after the gateway's own
 *    validation call (see OnlinePaymentService.settle).
 */
@ApiTags('Online payment')
@Controller('payment-gateway')
export class PaymentGatewayController {
  constructor(
    private readonly online: OnlinePaymentService,
    private readonly checkout: DigitalCheckoutService,
  ) {}

  @Get('digital/booking-fee')
  @Auth()
  @ApiOperation({
    summary:
      'What a custom digital request costs to start, as an admin set it (the amount comes off the bill)',
  })
  async bookingFee() {
    return { amount: await this.checkout.bookingFee() };
  }

  @Post('digital/start')
  @Auth()
  @Roles(UserRole.CLIENT)
  @ApiOperation({
    summary:
      'CLIENT: pay for a digital order before it is placed. The order is created only once the money is in.',
  })
  startDigital(
    @Body() dto: DigitalCheckoutDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.online.startDigitalCheckout(dto, req.user.id);
  }

  @Get('status')
  @Auth()
  @ApiOperation({ summary: 'Whether online payment is switched on at all' })
  isOn() {
    return { isOn: this.online.isOn() };
  }

  @Post('orders/:orderId/start')
  @Auth()
  @Roles(UserRole.CLIENT)
  @ApiOperation({
    summary:
      "CLIENT: start paying one of my orders online; gives back the gateway's page to open",
  })
  start(
    @Param('orderId') orderId: string,
    @Body() dto: StartOnlinePaymentDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.online.start(orderId, dto.amount, req.user.id);
  }

  @Get('payments/:tranId')
  @Auth()
  @ApiOperation({ summary: 'How one of my own payment attempts ended' })
  status(@Param('tranId') tranId: string, @Req() req: AuthenticatedRequest) {
    return this.online.statusOf(tranId, req.user.id);
  }

  /* The gateway's server-to-server call. It is the one that counts the money, even if the browser never returns. */
  @Post('ipn')
  @ApiExcludeEndpoint()
  async ipn(@Body() body: GatewayCallbackBody) {
    const tranId = text(body.tran_id);
    const valId = text(body.val_id);
    const status = text(body.status).toUpperCase();
    if (!tranId) return { ok: true };
    if (status === 'VALID' || status === 'VALIDATED') {
      if (valId) await this.online.settle(tranId, valId);
      return { ok: true };
    }
    await this.online.markNotPaid(
      tranId,
      status === 'CANCELLED' ? 'CANCELLED' : 'FAILED',
      text(body.error) || `The gateway says: ${status || 'no status'}`,
    );
    return { ok: true };
  }

  /*
   * The three addresses the gateway sends the client's browser to. They only move the person back into the app;
   * the payment itself is settled by the validation call, which is asked for here as well in case the IPN is slow.
   */
  @Post('return/:kind')
  @ApiExcludeEndpoint()
  async returnPost(
    @Param('kind') kind: string,
    @Body() body: GatewayCallbackBody,
    @Res() res: Response,
  ) {
    await this.handleReturn(kind, text(body.tran_id), text(body.val_id), res);
  }

  @Get('return/:kind')
  @ApiExcludeEndpoint()
  async returnGet(
    @Param('kind') kind: string,
    @Query('tran_id') tranId: string,
    @Query('val_id') valId: string,
    @Res() res: Response,
  ) {
    await this.handleReturn(kind, text(tranId), text(valId), res);
  }

  private async handleReturn(
    kind: string,
    tranId: string,
    valId: string,
    res: Response,
  ) {
    let ended = kind === 'cancel' ? 'cancelled' : 'failed';
    if (tranId && kind === 'success' && valId) {
      const settled = await this.online
        .settle(tranId, valId)
        .catch(() => ({ status: 'FAILED' }));
      ended = settled.status === 'PAID' ? 'paid' : 'failed';
    } else if (tranId) {
      await this.online.markNotPaid(
        tranId,
        kind === 'cancel' ? 'CANCELLED' : 'FAILED',
      );
    }
    // Back into the chat of the order that was being paid for: the answer is read there, not on a page of its own.
    const back = new URL(this.online.appUrl());
    if (tranId) {
      const where = await this.online.chatOf(tranId);
      if (where.categoryId) back.searchParams.set('service', where.categoryId);
      if (where.orderId) back.searchParams.set('tab', where.orderId);
    }
    back.searchParams.set('payment', ended);
    if (tranId) back.searchParams.set('ref', tranId);
    res.redirect(302, back.toString());
  }
}
