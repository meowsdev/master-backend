import {
  HttpException,
  Logger,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import { Namespace, Socket } from 'socket.io';
import { CallService } from './call.service';
import { CallEmitter, CallUser } from './call.types';
import {
  CallActiveListDto,
  CallIdDto,
  CallMediaDto,
  CallScopeDto,
  CallSignalDto,
  StartCallDto,
} from './dto/call.dto';

type Ack<T = unknown> = ({ ok: true } & T) | { ok: false; error: string };

/*
 * Socket side of calls. It shares the /chat namespace (and so the one socket the web already keeps open and the
 * chat's handshake login): Nest gives every gateway of one namespace the same Namespace object, and ChatGateway's
 * middleware has put the logged-in user in client.data before any of these handlers run. Nothing in ChatGateway
 * is changed. Every handler answers through the Socket.IO acknowledgement: { ok: true, ... } or { ok: false, error }.
 * Event names and payloads: docs/calls.md.
 */
@WebSocketGateway({ namespace: '/chat' })
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    exceptionFactory: () => new WsException('Invalid call payload'),
  }),
)
export class CallGateway
  implements OnGatewayInit, OnGatewayDisconnect, CallEmitter
{
  @WebSocketServer()
  server!: Namespace;

  private readonly logger = new Logger(CallGateway.name);

  constructor(private readonly calls: CallService) {}

  afterInit() {
    this.calls.attach(this);
  }

  handleDisconnect(client: Socket) {
    this.calls.handleDisconnect(client.id);
  }

  @SubscribeMessage('call:start')
  start(@ConnectedSocket() client: Socket, @MessageBody() dto: StartCallDto) {
    return this.run(client, (user) =>
      this.calls.start(
        user,
        client.id,
        dto.scope,
        dto.scopeId,
        dto.kind ?? 'AUDIO',
      ),
    );
  }

  @SubscribeMessage('call:join')
  join(@ConnectedSocket() client: Socket, @MessageBody() dto: CallIdDto) {
    return this.run(client, (user) =>
      this.calls.join(user, client.id, dto.callId),
    );
  }

  @SubscribeMessage('call:decline')
  decline(@ConnectedSocket() client: Socket, @MessageBody() dto: CallIdDto) {
    return this.run(client, (user) => this.calls.decline(user, dto.callId));
  }

  @SubscribeMessage('call:leave')
  leave(@ConnectedSocket() client: Socket, @MessageBody() dto: CallIdDto) {
    return this.run(client, () => this.calls.leave(client.id, dto.callId));
  }

  @SubscribeMessage('call:signal')
  signal(@ConnectedSocket() client: Socket, @MessageBody() dto: CallSignalDto) {
    return this.run(client, () =>
      this.calls.relaySignal(client.id, dto.callId, dto.toSocketId, dto.signal),
    );
  }

  @SubscribeMessage('call:media')
  media(@ConnectedSocket() client: Socket, @MessageBody() dto: CallMediaDto) {
    return this.run(client, () =>
      this.calls.setMedia(client.id, dto.callId, dto),
    );
  }

  @SubscribeMessage('call:active')
  active(@ConnectedSocket() client: Socket, @MessageBody() dto: CallScopeDto) {
    return this.run(client, async (user) => ({
      call: await this.calls.activeIn(user, dto.scope, dto.scopeId),
    }));
  }

  @SubscribeMessage('call:active-list')
  activeList(
    @ConnectedSocket() client: Socket,
    @MessageBody() dto: CallActiveListDto,
  ) {
    return this.run(client, (user) => ({
      calls: this.calls.activeList(user, client.id, dto.scope),
    }));
  }

  // CallEmitter: how CallService reaches sockets.
  toUser(userId: string, event: string, payload: unknown) {
    this.server?.to(`user:${userId}`).emit(event, payload);
  }

  toSocket(socketId: string, event: string, payload: unknown) {
    this.server?.to(socketId).emit(event, payload);
  }

  toCall(
    callId: string,
    event: string,
    payload: unknown,
    exceptSocketId?: string,
  ) {
    const room = this.server?.to(callRoom(callId));
    (exceptSocketId ? room?.except(exceptSocketId) : room)?.emit(
      event,
      payload,
    );
  }

  joinCallRoom(socketId: string, callId: string) {
    this.server?.in(socketId).socketsJoin(callRoom(callId));
  }

  leaveCallRoom(socketId: string, callId: string) {
    this.server?.in(socketId).socketsLeave(callRoom(callId));
  }

  toRoom(room: string, event: string, payload: unknown) {
    this.server?.to(room).emit(event, payload);
  }

  joinRoom(socketId: string, room: string) {
    this.server?.in(socketId).socketsJoin(room);
  }

  closeCallRoom(callId: string) {
    this.server?.in(callRoom(callId)).socketsLeave(callRoom(callId));
  }

  /** Runs one request as the socket's logged-in user and turns any refusal into { ok: false, error }. */
  private async run<T extends object>(
    client: Socket,
    work: (user: CallUser) => Promise<T> | T,
  ): Promise<Ack<T>> {
    const data = client.data as
      | { user?: { id?: string; role?: string; name?: string | null } }
      | undefined;
    const user = data?.user;
    if (!user?.id || !user.role) return { ok: false, error: 'Unauthorized' };
    try {
      return {
        ok: true,
        ...(await work({ id: user.id, role: user.role, name: user.name })),
      };
    } catch (err) {
      const error = errorMessage(err);
      if (!(err instanceof HttpException))
        this.logger.warn(`Call request failed: ${error}`);
      return { ok: false, error };
    }
  }
}

const callRoom = (callId: string) => `call:${callId}`;

function errorMessage(err: unknown): string {
  if (err instanceof HttpException) {
    const response = err.getResponse() as
      string | { message?: string | string[] };
    const message = typeof response === 'string' ? response : response.message;
    return (Array.isArray(message) ? message[0] : message) || err.message;
  }
  return err instanceof Error ? err.message : 'Call failed';
}
