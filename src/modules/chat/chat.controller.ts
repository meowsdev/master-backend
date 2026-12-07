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
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { ChatGateway } from './chat.gateway';
import { ChatService } from './chat.service';
import { ChatReadService } from './chat-read.service';
import { CreateChatSessionDto } from './dto/create-chatSession.dto';
import { SendMessageDto } from './dto/send-message.dto';
import { isOrderStaff } from '../auth/role-policy';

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

  @ApiPropertyOptional({ description: "'general' or an order id; omit for all tabs" })
  @IsOptional()
  @IsString()
  orderId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Paging: only messages older than this message (offset is then ignored)' })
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
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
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
    @Optional() private readonly reads?: ChatReadService,
  ) {}

  /** The signed-in person's unread messages, per order tab (their own read marks; see ChatReadService). */
  @Get('unread')
  @ApiOperation({ summary: 'Unread messages per order tab, for the signed-in user' })
  unread(@Req() req: AuthenticatedRequest) {
    if (!this.reads) return { orders: {}, total: 0 };
    return this.reads.unread(req.user.id, req.user.role);
  }

  /** The signed-in person has seen this tab up to now: its unread count drops to 0 for them only. */
  @Post('conversations/:conversationId/read-mark')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark one order tab as read up to now, for the signed-in user only' })
  async markTabRead(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Body() dto: ReadMarkDto,
  ) {
    await this.assertAccess(req.user.id, conversationId);
    await this.reads?.markRead(req.user.id, conversationId, dto.orderId ?? null);
    // Their other open tabs drop the badge too.
    this.chatGateway.publishToUser(req.user.id, 'chatRead', { conversationId, orderId: dto.orderId ?? null });
    return { ok: true };
  }

  @Post('conversations')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get or create a conversation for your customer profile',
  })
  async getOrCreateConversation(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateChatSessionDto,
  ) {
    let customerProfile = await this.prisma.customerProfile.findUnique({
      where: { userId: req.user.id },
      select: { id: true },
    });
    if (!customerProfile) {
      customerProfile = await this.prisma.customerProfile.create({
        data: { userId: req.user.id },
        select: { id: true },
      });
    }

    let targetServiceId = dto.serviceId;
    // An active service, or one this customer has an order on: admin custom and quotation orders hang off a hidden
    // (inactive) service, and without this their chat fell back to another service's conversation, so the
    // customer's messages on such an order were refused ("Order not found in this conversation").
    const service = targetServiceId
      ? await this.prisma.service.findFirst({
          where: {
            id: targetServiceId,
            isDeleted: false,
            OR: [
              { isActive: true },
              { orders: { some: { customerId: customerProfile.id } } },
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
      customerProfileId: customerProfile.id,
      providerId: dto.providerId,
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
  ) {
    return this.chatService.getUserConversations(
      req.user.id,
      unreadOnly === 'true',
    );
  }

  @Post('conversations/:conversationId/participants')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Conversation participant/counselor adds or reactivates a provider/counselor',
  })
  async addParticipant(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Body() dto: AddChatParticipantDto,
  ) {
    await this.assertAccess(req.user.id, conversationId);
    return this.chatService.addParticipant(conversationId, dto.userId);
  }

  @Post('conversations/:conversationId/assign-provider')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Counselor/Admin/Owner assigns a verified provider to the chat and order',
  })
  async assignProvider(
    @Req() req: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Body() dto: AddChatParticipantDto,
  ) {
    await this.assertAccess(req.user.id, conversationId);
    const result = await this.chatService.assignProviderToConversation(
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
   * Retired: this route made an order with a hand-picked provider and never offered it through order
   * dispatch, so no provider covering the area ever saw it. Orders are placed from the Place Order panel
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
  @ApiOperation({ summary: 'Mark all unread incoming messages as read in conversation' })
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

    const isStaffOrCounselor = isOrderStaff(user?.role);

    const conversation = await this.prisma.chatSession.findFirst({
      where: isStaffOrCounselor
        ? { id: conversationId }
        : {
            id: conversationId,
            OR: [
              { customerId: userId },
              { customerUser: { id: userId } },
              { customerProfile: { userId } },
              { counselorId: userId },
              { providerId: userId },
              { participants: { some: { userId, isActive: true } } },
            ],
          },
      select: { id: true, counselorId: true, flowType: true },
    });

    if (!conversation) {
      throw new ForbiddenException('Conversation access denied');
    }

    if (!conversation.counselorId && user?.role === 'COUNSELOR') {
      await this.prisma.chatSession
        .update({
          where: { id: conversationId },
          data: { counselorId: userId, assignedAt: new Date() },
        })
        .catch(() => {});
    }

    await this.prisma.chatParticipant
      .upsert({
        where: {
          sessionId_userId: {
            sessionId: conversationId,
            userId,
          },
        },
        update: {
          isActive: true,
          leftAt: null,
        },
        create: {
          sessionId: conversationId,
          userId,
          isActive: true,
        },
      })
      .catch(() => {});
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
