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
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  RequestScheduleChangeDto,
  RespondScheduleChangeDto,
} from './dto/schedule-change.dto';
import { OrderScheduleChangeService } from './order-schedule-change.service';

interface AuthenticatedRequest {
  user: { id: string; role: UserRole; name?: string | null };
}

@ApiTags('Order schedule')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrderScheduleChangeController {
  constructor(private readonly schedule: OrderScheduleChangeService) {}

  @Get('schedule-change/options')
  @ApiOperation({
    summary: 'The hour windows a schedule change can be moved to (8 AM - 8 PM)',
  })
  options() {
    return this.schedule.options();
  }

  @Get(':orderId/schedule-changes')
  @ApiOperation({
    summary:
      "An order's schedule changes, newest first (its customer, provider, technician and staff)",
  })
  list(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.schedule.list(orderId, req.user);
  }

  @Post(':orderId/schedule-changes')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Ask for a new visit day / time (the other side approves; staff change it at once; unanswered for 3 hours it stands)',
  })
  request(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: RequestScheduleChangeDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.schedule.request(orderId, dto, req.user);
  }

  @Patch('schedule-changes/:changeId')
  @ApiOperation({
    summary:
      'Approve or turn down a waiting schedule change (the other side, or any staff)',
  })
  respond(
    @Param('changeId', new ParseUUIDPipe()) changeId: string,
    @Body() dto: RespondScheduleChangeDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.schedule.respond(changeId, dto.approve, dto.note, req.user);
  }
}
