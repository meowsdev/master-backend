import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';
import {
  RemovePushSubscriptionDto,
  SaveDeviceTokenDto,
  SavePushSubscriptionDto,
} from './dto/save-push-subscription.dto';
import { PushService } from './push.service';

/**
 * Open to anyone on purpose: it is this site's own public key. The browser needs it to subscribe, it is in
 * every page's JavaScript anyway, and it can only be used to send pushes signed by the private key the server
 * keeps. Null means push is off on this server, and the browser then does not ask for permission at all.
 */
@ApiTags('Push')
@Controller('push')
export class PushKeyController {
  constructor(private readonly push: PushService) {}

  @Get('public-key')
  @ApiOperation({
    summary: "Anyone: this site's push key, or null if push is off",
  })
  publicKey() {
    return { publicKey: this.push.publicKey() };
  }
}

/** Where a browser says "notify me even when I am closed", and takes it back. Everyone, their own only. */
@ApiTags('Push')
@Auth()
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  @Post('subscribe')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Notify this browser of mine while the app is closed',
  })
  subscribe(
    @Req() req: AuthenticatedRequest & Request,
    @Body() dto: SavePushSubscriptionDto,
  ) {
    return this.push.save(req.user.id, {
      ...dto,
      userAgent: req.headers['user-agent'] ?? null,
    });
  }

  @Delete('subscribe')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop notifying this browser of mine' })
  unsubscribe(
    @Req() req: AuthenticatedRequest,
    @Body() dto: RemovePushSubscriptionDto,
  ) {
    return this.push.remove(req.user.id, dto.endpoint);
  }

  /*
   * The same two for the mobile app. A phone has a token, not an address with
   * keys, so it cannot use the two above: `SavePushSubscriptionDto` demands an
   * https URL and the pair of browser keys. Everything else is shared — one
   * table, one cap per person, one place to look for "where do we reach them".
   */
  @Post('device')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Notify this phone of mine while the app is closed' })
  saveDevice(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SaveDeviceTokenDto,
  ) {
    return this.push.saveDevice(req.user.id, dto.token, dto.platform);
  }

  @Delete('device/:token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop notifying this phone of mine' })
  removeDevice(
    @Req() req: AuthenticatedRequest,
    @Param('token') token: string,
  ) {
    return this.push.removeDevice(req.user.id, token);
  }
}
