import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { BroadcastService } from './broadcast.service';
import {
  AUDIENCE_ROLES,
  AudienceRole,
  BroadcastAudienceDto,
  BroadcastSmsPlanDto,
  CreateBroadcastDto,
  PRESENCES,
  Presence,
  VERIFICATIONS,
  Verification,
} from './dto/broadcast.dto';
import { Auth } from '../auth/decorators/auth.decorator';

/** Admin only: offers and notices to many clients, partners and specialists at once. */
@ApiTags('Broadcasts')
@Auth([UserRole.ADMIN], 'canSendBroadcasts')
@Controller('broadcasts')
export class BroadcastController {
  constructor(private readonly broadcasts: BroadcastService) {}

  @Get()
  @ApiOperation({ summary: 'The last 50 broadcasts, newest first' })
  list() {
    return this.broadcasts.list();
  }

  @Get('candidates')
  @ApiOperation({ summary: 'People to pick from, most completed orders first' })
  candidates(
    @Query('role') role?: string,
    @Query('verification') verification?: string,
    @Query('presence') presence?: string,
    @Query('search') search?: string,
  ) {
    const audienceRole: AudienceRole = (
      AUDIENCE_ROLES as readonly string[]
    ).includes(role ?? '')
      ? (role as AudienceRole)
      : 'CLIENT';
    const verify: Verification = (VERIFICATIONS as readonly string[]).includes(
      verification ?? '',
    )
      ? (verification as Verification)
      : 'ALL';
    const reach: Presence = (PRESENCES as readonly string[]).includes(
      presence ?? '',
    )
      ? (presence as Presence)
      : 'ALL';
    return this.broadcasts.candidates(
      { audienceRole, verification: verify, presence: reach },
      search,
    );
  }

  @Post('preview')
  @ApiOperation({
    summary: 'How many people this audience reaches, with the first names',
  })
  preview(@Body() dto: BroadcastAudienceDto) {
    return this.broadcasts.preview(dto);
  }

  @Post('sms-plan')
  @ApiOperation({
    summary:
      'What the SMS half would cost, the gateway balance, and whether it may go out',
  })
  smsPlan(@Body() dto: BroadcastSmsPlanDto) {
    return this.broadcasts.smsPlan(dto);
  }

  @Post()
  @ApiOperation({ summary: 'Send now, or schedule, a broadcast' })
  create(
    @Body() dto: CreateBroadcastDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.broadcasts.create(req.user.id, dto);
  }

  @Post(':id/cancel')
  @ApiOperation({
    summary: 'Cancel a scheduled broadcast that has not started',
  })
  cancel(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.broadcasts.cancel(id);
  }
}
