import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ClaimSupportLockDto,
  OpenSupportThreadDto,
  SendSupportMessageDto,
  SupportDirectoryQueryDto,
  SupportMessagesPageDto,
} from './dto/support-chat.dto';
import { SupportChatService } from './support-chat.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

/*
 * Direct chat between platform staff and a partner or client. Who may do what is decided in the
 * service (staff see every thread, a member only their own), never by the client.
 */
@ApiTags('Support chat')
@Auth()
@Controller('support-chat')
export class SupportChatController {
  constructor(private readonly support: SupportChatService) {}

  @Get('directory')
  @ApiOperation({
    summary: 'Staff: partners or clients with their latest support message',
  })
  directory(
    @Req() req: AuthenticatedRequest,
    @Query() query: SupportDirectoryQueryDto,
  ) {
    return this.support.listDirectory(req.user, query.role, query.search);
  }

  @Post('threads')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Staff: open or start the thread with one partner or client',
  })
  openForStaff(
    @Req() req: AuthenticatedRequest,
    @Body() dto: OpenSupportThreadDto,
  ) {
    return this.support.openThreadForStaff(req.user, dto.memberId);
  }

  @Get('unread')
  @ApiOperation({
    summary:
      'Staff: unread member messages per list (partners, specialists, clients)',
  })
  unread(@Req() req: AuthenticatedRequest) {
    return this.support.unreadForStaff(req.user);
  }

  @Get('me')
  @ApiOperation({
    summary: 'Partner/client: own support thread id and unread count',
  })
  mine(@Req() req: AuthenticatedRequest) {
    return this.support.getMine(req.user);
  }

  @Post('me')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Partner/client: open own support thread' })
  openOwn(@Req() req: AuthenticatedRequest) {
    return this.support.openOwnThread(req.user);
  }

  @Get('threads/:threadId/messages')
  messages(
    @Req() req: AuthenticatedRequest,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
    @Query() page: SupportMessagesPageDto,
  ) {
    return this.support.getMessages(req.user, threadId, page);
  }

  @Post('threads/:threadId/messages')
  send(
    @Req() req: AuthenticatedRequest,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
    @Body() dto: SendSupportMessageDto,
  ) {
    return this.support.sendMessage(req.user, threadId, dto);
  }

  @Get('threads/:threadId/lock')
  @ApiOperation({
    summary: 'Staff: who is handling this thread now (support lock)',
  })
  lock(
    @Req() req: AuthenticatedRequest,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
  ) {
    return this.support.getLock(req.user, threadId);
  }

  @Post('threads/:threadId/lock')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Staff: take the thread (open / typing keeps it); admin and manager may take it over',
  })
  claimLock(
    @Req() req: AuthenticatedRequest,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
    @Body() dto: ClaimSupportLockDto,
  ) {
    return this.support.claimLock(req.user, threadId, dto?.takeOver === true);
  }

  @Delete('threads/:threadId/lock')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Staff: leave the thread, so others can write' })
  releaseLock(
    @Req() req: AuthenticatedRequest,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
  ) {
    return this.support.releaseLock(req.user, threadId);
  }

  @Get('threads/:threadId/read-state')
  @ApiOperation({
    summary: 'How far the other side has read this thread (the chat ticks)',
  })
  readState(
    @Req() req: AuthenticatedRequest,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
  ) {
    return this.support.getReadState(req.user, threadId);
  }

  @Post('threads/:threadId/read')
  @HttpCode(HttpStatus.OK)
  read(
    @Req() req: AuthenticatedRequest,
    @Param('threadId', new ParseUUIDPipe()) threadId: string,
  ) {
    return this.support.markRead(req.user, threadId);
  }
}
