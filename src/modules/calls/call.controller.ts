import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CallService } from './call.service';
import { CallScopeDto } from './dto/call.dto';
import { iceServersFor } from './ice-servers';

interface AuthenticatedRequest {
  user: { id: string; role: string; name?: string | null };
}

/** REST side of calls: what a page needs before it opens the socket call (docs/calls.md). */
@ApiTags('Calls')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('calls')
export class CallController {
  constructor(private readonly calls: CallService) {}

  @Get('ice-servers')
  @ApiOperation({
    summary: "STUN / TURN servers for this user's WebRTC connections",
  })
  iceServers(@Req() req: AuthenticatedRequest) {
    return { iceServers: iceServersFor(req.user.id) };
  }

  @Get('active')
  @ApiOperation({
    summary:
      'The call running in an order chat or support thread, if any (for a "Join call" bar)',
  })
  async active(@Req() req: AuthenticatedRequest, @Query() query: CallScopeDto) {
    return {
      call: await this.calls.activeIn(req.user, query.scope, query.scopeId),
    };
  }
}
