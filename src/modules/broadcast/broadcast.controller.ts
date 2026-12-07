import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { BroadcastService } from './broadcast.service';
import {
  AUDIENCE_ROLES,
  AudienceRole,
  BroadcastAudienceDto,
  CreateBroadcastDto,
  VERIFICATIONS,
  Verification,
} from './dto/broadcast.dto';

/** Admin only: offers and notices to many customers, providers and technicians at once. */
@ApiTags('Broadcasts')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@CounselorMay('canSendBroadcasts')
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
    @Query('search') search?: string,
  ) {
    const audienceRole: AudienceRole = (
      AUDIENCE_ROLES as readonly string[]
    ).includes(role ?? '')
      ? (role as AudienceRole)
      : 'CUSTOMER';
    const verify: Verification = (VERIFICATIONS as readonly string[]).includes(
      verification ?? '',
    )
      ? (verification as Verification)
      : 'ALL';
    return this.broadcasts.candidates(
      { audienceRole, verification: verify },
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
