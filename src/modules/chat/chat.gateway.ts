import {
  Inject,
  Logger,
  Optional,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { Namespace, Socket } from 'socket.io';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { getAccessSecret, getFrontendOrigins } from '../auth/auth.config';
import { ACCESS_COOKIE, readCookieFromHeader } from '../auth/auth-cookies.util';
import { isAccessTokenRevoked } from '../auth/access-token-revocation';
import type { PushSender } from '../push/push-sender';
import { PUSH_SENDER } from '../push/push-sender';
import { ChatService } from './chat.service';
import { UserPresence, userRoom } from './user-presence';
import { ChatReadService } from './chat-read.service';
import { SendMessageDto } from './dto/send-message.dto';
import {
  CONVERSATION_ACCESS_DENIED,
  openConversationFor,
} from './conversation-access';

export class ConversationRoomDto {
  @IsUUID()
  conversationId!: string;
}

export class MessageHistoryDto extends ConversationRoomDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;

  @IsOptional()
  @IsInt()
  @Min(0)
  offset = 0;
}

// Connect to /chat with handshake.auth.token set to an access JWT.
@WebSocketGateway({
  namespace: '/chat',
  maxHttpBufferSize: 64 * 1024,
  cors: {
    // Cookie auth makes cross-site WebSocket hijacking possible, so only the
    // configured frontend origins are allowed (any origin when unset, in dev).
    origin: (
      requestOrigin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => {
      const allowed = getFrontendOrigins();
      callback(
        null,
        allowed.length === 0 ||
          !requestOrigin ||
          allowed.includes(requestOrigin),
      );
    },
    credentials: true,
  },
})
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    exceptionFactory: () => new WsException('Invalid chat payload'),
  }),
)
export class ChatGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    UserPresence
{
  @WebSocketServer()
  server!: Namespace;

  private readonly logger = new Logger(ChatGateway.name);

  constructor(
    private readonly chatService: ChatService,
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    private readonly redis: RedisService,
    @Optional() private readonly reads?: ChatReadService,
    @Optional() @Inject(PUSH_SENDER) private readonly push?: PushSender,
  ) {}

  afterInit(server: Namespace) {
    this.logger.log('Chat WebSocket Gateway initialized');
    server.use((client, next) => {
      void this.authenticate(client).then(
        () => next(),
        (err) => {
          this.logger.warn(`WebSocket handshake rejected: ${err.message}`);
          next(new Error('Unauthorized'));
        },
      );
    });
  }

  handleConnection(client: Socket) {
    const userId = client.data?.userId || 'unknown';
    this.logger.log(`Socket client connected: ${client.id} (user: ${userId})`);
    // One private room per user: order offers and other personal alerts are addressed to it, and the room
    // existing is what "this person is online" means (user-presence.ts).
    if (client.data?.userId) void client.join(userRoom(client.data.userId));
  }

  /** Sends an event to every open tab of one user, and to nobody else. */
  publishToUser(userId: string, event: string, payload: unknown) {
    this.server.to(userRoom(userId)).emit(event, payload);
  }

  /*
   * UserPresence. Read straight off the rooms the sockets are already in, so there is no second list to keep in
   * step and nothing to leak when a connection dies: socket.io removes a socket from its rooms on disconnect.
   *
   * The rooms of one Node process. The app runs as a single instance (ecosystem.config.cjs, `instances: 1`); were
   * it ever to run as several, this would see only its own connections and would have to ask the Redis adapter
   * instead (`await this.server.adapter.sockets(new Set([room]))`, which is slower but cluster-wide).
   */
  isUserOnline(userId: string): boolean {
    const room = this.server?.adapter?.rooms?.get(userRoom(userId));
    return (room?.size ?? 0) > 0;
  }

  onlineUserIds(candidateIds: string[]): Set<string> {
    return new Set(candidateIds.filter((id) => this.isUserOnline(id)));
  }

  handleDisconnect(client: Socket) {
    const userId = client.data?.userId || 'unknown';
    this.logger.log(
      `Socket client disconnected: ${client.id} (user: ${userId})`,
    );
  }

  private async authenticate(client: Socket): Promise<string> {
    if (client.data?.userId) {
      return client.data.userId;
    }

    const auth = (client.handshake.auth || {}) as { token?: unknown };
    const query = (client.handshake.query || {}) as { token?: unknown };
    const headers = client.handshake.headers || {};

    // Browsers authenticate with the httpOnly access_token cookie; the
    // explicit handshake token remains for non-browser / legacy clients.
    const supplied =
      auth.token ??
      query.token ??
      headers.authorization ??
      headers.token ??
      readCookieFromHeader(headers.cookie, ACCESS_COOKIE);

    if (typeof supplied !== 'string' || !supplied.trim()) {
      throw new WsException('Unauthorized: No access token supplied');
    }

    const token = supplied.replace(/^Bearer\s+/i, '').trim();
    const secret = getAccessSecret();

    if (!token || !secret) {
      throw new WsException('Unauthorized: Invalid token configuration');
    }

    try {
      const payload = await this.jwtService.verifyAsync<{
        sub?: string;
        exp?: number;
      }>(token, { secret, algorithms: ['HS256'] });

      if (typeof payload.sub !== 'string' || typeof payload.exp !== 'number') {
        throw new Error('Invalid access token payload');
      }

      if (await isAccessTokenRevoked(this.redis, token, this.logger)) {
        throw new Error('Revoked access token');
      }

      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: { id: true, status: true, role: true, name: true },
      });

      if (!user || user.status !== 'ACTIVE') {
        throw new Error('Inactive or non-existent user');
      }

      client.data = client.data || {};
      client.data.user = user;
      client.data.userId = user.id;

      return user.id;
    } catch (err: any) {
      this.logger.warn(`JWT verification failed for socket: ${err.message}`);
      throw new WsException('Unauthorized');
    }
  }

  private async authorize(client: Socket, conversationId: string) {
    const userId = await this.authenticate(client);

    const conversation = await openConversationFor(
      this.prisma,
      conversationId,
      userId,
      client.data?.user?.role,
    );

    if (!conversation) throw new WsException(CONVERSATION_ACCESS_DENIED);

    return userId;
  }

  private room(conversationId: string) {
    return `conversation:${conversationId}`;
  }

  @SubscribeMessage('joinConversation')
  async joinConversation(
    @ConnectedSocket() client: Socket,
    @MessageBody() dto: ConversationRoomDto,
  ) {
    await this.authorize(client, dto.conversationId);
    await client.join(this.room(dto.conversationId));
    await client.join(dto.conversationId);
    this.logger.log(
      `Socket ${client.id} joined room conversation:${dto.conversationId}`,
    );
    return { success: true, conversationId: dto.conversationId };
  }

  @SubscribeMessage('leaveConversation')
  async leaveConversation(
    @ConnectedSocket() client: Socket,
    @MessageBody() dto: ConversationRoomDto,
  ) {
    const userId = await this.authorize(client, dto.conversationId);
    await this.chatService.leaveConversation(dto.conversationId, userId);
    await client.leave(this.room(dto.conversationId));
    await client.leave(dto.conversationId);
    return { success: true, conversationId: dto.conversationId };
  }

  @SubscribeMessage('leaveRoom')
  async leaveRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() dto: ConversationRoomDto,
  ) {
    await client.leave(this.room(dto.conversationId));
    await client.leave(dto.conversationId);
    return { success: true, conversationId: dto.conversationId };
  }

  @SubscribeMessage('sendMessage')
  async sendMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() dto: SendMessageDto,
  ) {
    const conversationId = dto.conversationId || dto.sessionId;
    if (!conversationId) {
      throw new WsException('conversationId is required');
    }
    const senderId = await this.authorize(client, conversationId);
    if (!dto.text?.trim() && !dto.fileUrl?.trim()) {
      throw new WsException('Message text or file URL is required');
    }
    const message = await this.chatService.saveMessage(senderId, {
      ...dto,
      conversationId,
    });
    this.publishMessage(message);
    return message;
  }

  @SubscribeMessage('typing')
  async handleTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() dto: ConversationRoomDto,
  ) {
    const userId = await this.authorize(client, dto.conversationId);
    const userName = client.data?.user?.name || 'Someone';
    client.to(this.room(dto.conversationId)).emit('userTyping', {
      conversationId: dto.conversationId,
      userId,
      userName,
    });
  }

  @SubscribeMessage('stopTyping')
  async handleStopTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() dto: ConversationRoomDto,
  ) {
    const userId = await this.authorize(client, dto.conversationId);
    client.to(this.room(dto.conversationId)).emit('userStoppedTyping', {
      conversationId: dto.conversationId,
      userId,
    });
  }

  publishMessage(message: Awaited<ReturnType<ChatService['saveMessage']>>) {
    if (!message?.sessionId) return;
    const room = this.room(message.sessionId);
    if (this.server) {
      try {
        this.server.to(room).emit('newMessage', message);
        this.server.to(message.sessionId).emit('newMessage', message);
        this.logger.log(`Broadcasted newMessage to room ${room}`);
      } catch (err: any) {
        this.logger.warn(`Failed to broadcast message: ${err.message}`);
      }
      // Never fails the send: the message is saved; only the alerts may be missed.
      void this.notifyMembers(message);
    }
  }

  /*
   * Every member of the chat hears of a new message in their own room (user:<id>): the client, the order's
   * partner and specialist, and the staff who joined the chat (ChatReadService.members). The sender gets
   * `conversationUpdated` only (their other tabs); everyone else also gets `chatNotification`, the alert.
   * `conversationUpdated` used to go to every connected user, with the message in it; now only to members.
   */
  private async notifyMembers(
    message: Awaited<ReturnType<ChatService['saveMessage']>>,
  ) {
    if (!this.reads) return;
    try {
      const members = await this.reads.members(
        message.sessionId,
        message.orderId ?? null,
      );
      const alert = await this.reads.notificationFor(message);
      for (const memberId of members) {
        this.publishToUser(memberId, 'conversationUpdated', {
          sessionId: message.sessionId,
          message,
        });
        if (memberId !== message.senderId) {
          this.publishToUser(memberId, 'chatNotification', alert);
          /*
           * Nobody is there to hear that alert when the app is closed, so the browser itself is asked to show
           * it. Someone whose app IS open is left out on purpose: their page already rings and pops the toast.
           * One tag per chat, so twenty messages replace each other instead of stacking twenty notifications.
           */
          if (!this.isUserOnline(memberId))
            void this.push?.sendToUser(memberId, {
              title: alert.senderName || 'New message',
              body: alert.preview,
              tag: `chat-${alert.conversationId}`,
            });
        }
      }
      // Writing in a tab means having read it.
      await this.reads.markRead(
        message.senderId,
        message.sessionId,
        message.orderId ?? null,
        message.createdAt,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to send chat alerts: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  publishMessagesRead(conversationId: string, readByUserId: string) {
    if (!conversationId) return;
    const room = this.room(conversationId);
    if (this.server) {
      try {
        this.server
          .to(room)
          .emit('messagesRead', { conversationId, readByUserId });
        // Only the reader's own tabs: this used to go to every connected user.
        this.publishToUser(readByUserId, 'conversationRead', {
          conversationId,
          readByUserId,
        });
        this.logger.log(
          `Broadcasted messagesRead for ${conversationId} by ${readByUserId}`,
        );
      } catch (err: any) {
        this.logger.warn(`Failed to broadcast messagesRead: ${err.message}`);
      }
    }
  }

  @SubscribeMessage('markAsRead')
  async handleMarkAsRead(
    @ConnectedSocket() client: Socket,
    @MessageBody() dto: ConversationRoomDto,
  ) {
    const userId = await this.authorize(client, dto.conversationId);
    const result = await this.chatService.markConversationAsRead(
      userId,
      dto.conversationId,
    );
    this.publishMessagesRead(dto.conversationId, userId);
    return result;
  }

  @SubscribeMessage('getMessages')
  async getMessages(
    @ConnectedSocket() client: Socket,
    @MessageBody() dto: MessageHistoryDto,
  ) {
    await this.authorize(client, dto.conversationId);
    return this.chatService.getMessages(
      dto.conversationId,
      dto.limit ?? 50,
      dto.offset ?? 0,
    );
  }
}
