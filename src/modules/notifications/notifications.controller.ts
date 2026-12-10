import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsISO8601, IsOptional } from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { NotificationsService } from './notifications.service';

interface AuthenticatedRequest {
  user: { id: string };
}

export class NotificationsPageDto {
  /** Older than this moment (the createdAt of the last one shown). */
  @IsOptional()
  @IsISO8601()
  before?: string;
}

/** The bell: a person's own news. Everyone sees only their own; there is nothing to write back. */
@ApiTags('Notifications')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'My notifications, newest first' })
  list(@Req() req: AuthenticatedRequest, @Query() query: NotificationsPageDto) {
    return this.notifications.list(req.user.id, query.before);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'How many of my notifications are unread' })
  async unread(@Req() req: AuthenticatedRequest) {
    return { unreadCount: await this.notifications.unreadCount(req.user.id) };
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark every notification of mine read' })
  readAll(@Req() req: AuthenticatedRequest) {
    return this.notifications.markAllRead(req.user.id);
  }

  @Post('order/:orderId/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark my notifications about one order read' })
  readOrder(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.notifications.markOrderRead(req.user.id, orderId);
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark one notification read' })
  read(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.notifications.markRead(req.user.id, id);
  }
}
