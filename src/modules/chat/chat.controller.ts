import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  GoneException,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { ChatGateway } from './chat.gateway';
import { ChatService } from './chat.service';
import { ChatReadService } from './chat-read.service';
import { DirectThreadService } from './direct-thread.service';
import { CreateChatSessionDto } from './dto/create-chatSession.dto';
import { OpenDirectThreadDto } from './dto/direct-thread.dto';
import { SendMessageDto } from './dto/send-message.dto';
import {
  CONVERSATION_ACCESS_DENIED,
  openConversationFor,
} from './conversation-access';
import { Auth } from '../auth/decorators/auth.decorator';

export class AddChatParticipantDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  userId!: string;
}

export class ChatHistoryQueryDto {
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset = 0;

  @ApiPropertyOptional({
    description: "'general' or an order id; omit for all tabs",
  })
  @IsOptional()
  @IsString()
  orderId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Paging: only messages older than this message (offset is then ignored)',
  })
  @IsOptional()
  @IsUUID()
  before?: string;
}

/** Which order tab of the conversation was read; omit for the conversation as a whole. */
class ReadMarkDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  orderId?: string;
}

type AuthenticatedRequest = Request & { user: { id: string; role?: string } };

@ApiTags('Chat')
@Auth()
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
@Controller('chat')
export class ChatController {
  constructor(
    private readonly chatService: ChatService,
    private readonly prisma: PrismaService,
    private readonly chatGateway: ChatGateway,
    private readonly direct: DirectThreadService,
    @Optional() private readonly reads?: ChatReadService,
  ) {}

  /** The signed-in person's unread messages, per order tab (their own read marks; see ChatReadService). */
  @Get('unread')
  @ApiOperation({
    summary: 'Unread messages per order tab, for the signed-in user',
  })
  unread(@Req() req: AuthenticatedRequest) {
    if (!this.reads) return { orders: {}, total: 0 };
    return this.reads.unread(req.user.id, req.user.role);
  }

  /** The signed-in person has seen this tab up to now: its unread count drops to 0 for them only. */
  @Post('conversations/:conversationId/read-mark')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Mark one order tab as read up to now, for the signed-in user only',
  })
  async markTabRead(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Body() dto: ReadMarkDto,
  ) {
    await this.assertAccess(req.user.id, conversationId);
    await this.reads?.markRead(
      req.user.id,
      conversationId,
      dto.orderId ?? null,
    );
    // Their other open tabs drop the badge too.
    this.chatGateway.publishToUser(req.user.id, 'chatRead', {
      conversationId,
      orderId: dto.orderId ?? null,
    });
    return { ok: true };
  }

  @Post('conversations')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get or create a conversation for your client profile',
  })
  async getOrCreateConversation(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateChatSessionDto,
  ) {
    let clientProfile = await this.prisma.clientProfile.findUnique({
      where: { userId: req.user.id },
      select: { id: true },
    });
    if (!clientProfile) {
      clientProfile = await this.prisma.clientProfile.create({
        data: { userId: req.user.id },
        select: { id: true },
      });
    }

    let targetServiceId = dto.serviceId;
    // An active service, or one this client has an order on: admin custom and quotation orders hang off a hidden
    // (inactive) service, and without this their chat fell back to another service's conversation, so the
    // client's messages on such an order were refused ("Order not found in this conversation").
    const service = targetServiceId
      ? await this.prisma.service.findFirst({
          where: {
            id: targetServiceId,
            isDeleted: false,
            OR: [
              { isActive: true },
              { orders: { some: { clientId: clientProfile.id } } },
            ],
          },
          select: { id: true },
        })
      : null;

    if (!service) {
      const fallbackService = await this.prisma.service.findFirst({
        where: { isActive: true, isDeleted: false },
        select: { id: true },
      });
      if (!fallbackService) {
        throw new BadRequestException(
          'No active service found to create consultation',
        );
      }
      targetServiceId = fallbackService.id;
    }

    return this.chatService.getOrCreateConversation({
      serviceId: targetServiceId!,
      clientProfileId: clientProfile.id,
      partnerId: dto.partnerId,
    });
  }

  /**
   * The client's own thread with one partner, from the Inbox (owner, 2026-12-31). Separate from
   * `POST /chat/conversations`, which is the client's chat for a main service and is what every order is a
   * tab inside: overloading that one would have put two meanings on the same route.
   */
  @Post('direct')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Open your own thread with one partner' })
  async openDirectThread(
    @Req() req: AuthenticatedRequest,
    @Body() dto: OpenDirectThreadDto,
  ) {
    return this.direct.getOrCreate({
      clientUserId: req.user.id,
      // No role on the session is not a client: the thread is refused rather than opened.
      clientRole: req.user.role ?? '',
      partnerUserId: dto.partnerId,
      serviceId: dto.serviceId,
    });
  }

  @Get('conversations')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get all chat conversations for current authenticated user',
  })
  async getMyConversations(
    @Req() req: AuthenticatedRequest,
    @Query('unreadOnly') unreadOnly?: string,
    @Query('direct') direct?: string,
  ) {
    return this.chatService.getUserConversations(
      req.user.id,
      unreadOnly === 'true',
      // Left out, the answer is the service chats alone, exactly what this route returned before direct
      // threads existed: the office's chat list on the web must not change shape under it.
      direct === 'true' ? 'DIRECT' : 'SERVICE',
    );
  }

  @Post('conversations/:conversationId/participants')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Conversation participant/counselor adds or reactivates a partner/counselor',
  })
  async addParticipant(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Body() dto: AddChatParticipantDto,
  ) {
    await this.assertAccess(req.user.id, conversationId);
    return this.chatService.addParticipant(conversationId, dto.userId);
  }

  @Post('conversations/:conversationId/assign-partner')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Counselor/Admin/Owner assigns a verified partner to the chat and order',
  })
  async assignPartner(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Body() dto: AddChatParticipantDto,
  ) {
    await this.assertAccess(req.user.id, conversationId);
    const result = await this.chatService.assignPartnerToConversation(
      conversationId,
      dto.userId,
      req.user.id,
    );
    this.chatGateway.publishMessage(result.message);
    return result;
  }

  @Post('messages')
  @ApiOperation({
    summary: 'Save a message and notify connected conversation members',
  })
  async sendMessage(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SendMessageDto,
  ) {
    const conversationId = dto.conversationId || dto.sessionId;
    if (!conversationId) {
      throw new BadRequestException('conversationId is required');
    }
    await this.assertAccess(req.user.id, conversationId);
    if (!dto.text?.trim() && !dto.fileUrl?.trim()) {
      throw new BadRequestException('Message text or file URL is required');
    }
    const message = await this.chatService.saveMessage(req.user.id, {
      ...dto,
      conversationId,
    });
    this.chatGateway.publishMessage(message);
    return message;
  }

  /**
   * Retired: this route made an order with a hand-picked partner and never offered it through order
   * dispatch, so no partner covering the area ever saw it. Orders are placed from the Place Order panel
   * (POST /order-placement), which sets the service location and dispatches by area.
   */
  @Post('orders/in-chat-booking')
  @ApiOperation({ summary: 'Retired. Place orders with POST /order-placement' })
  createInChatBooking() {
    throw new GoneException('Orders are placed from the Place Order panel.');
  }

  @Get('conversations/:conversationId/messages')
  @ApiOperation({ summary: 'Read conversation messages, newest first' })
  async getMessages(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Query() query: ChatHistoryQueryDto,
  ) {
    await this.assertAccess(req.user.id, conversationId);
    return this.chatService.getMessages(
      conversationId,
      query.limit,
      query.offset,
      req.user.id,
      query.orderId,
      query.before,
    );
  }

  @Patch('conversations/:conversationId/read')
  @Post('conversations/:conversationId/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark all unread incoming messages as read in conversation',
  })
  async markAsRead(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
  ) {
    await this.assertAccess(req.user.id, conversationId);
    const result = await this.chatService.markConversationAsRead(
      req.user.id,
      conversationId,
    );
    this.chatGateway.publishMessagesRead(conversationId, req.user.id);
    return result;
  }

  private async assertAccess(userId: string, conversationId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true },
    });

    const conversation = await openConversationFor(
      this.prisma,
      conversationId,
      userId,
      user?.role,
    );

    if (!conversation) throw new ForbiddenException(CONVERSATION_ACCESS_DENIED);
  }

  @Patch('counselor/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle counselor online/offline status' })
  setCounselorStatus(
    @Req() req: AuthenticatedRequest,
    @Body('isOnline') isOnline: boolean,
  ) {
    return this.chatService.setCounselorOnlineStatus(req.user.id, isOnline);
  }
}
