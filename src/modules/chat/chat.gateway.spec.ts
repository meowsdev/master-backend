/* eslint-disable @typescript-eslint/unbound-method */
jest.mock('@nestjs/jwt', () => ({ JwtService: class JwtService {} }));

import { ChatGateway } from './chat.gateway';
import { ChatService } from './chat.service';
import { ChatReadService } from './chat-read.service';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../../redis/redis.service';
import { Namespace, Socket } from 'socket.io';

describe('ChatGateway access control', () => {
  // The gateway reads the signing secret from the environment; set it here so this file does not depend on
  // another test (or a local .env) having set it first.
  beforeAll(() => {
    process.env.JWT_ACCESS_SECRET = 'test-secret';
  });

  const userId = 'user-1';
  const conversationId = 'conversation-1';
  let gateway: ChatGateway;
  let client: Socket;
  const socketActions = { join: jest.fn(), leave: jest.fn(), emit: jest.fn() };
  const chat = {
    saveMessage: jest.fn(),
    getMessages: jest.fn(),
    leaveConversation: jest.fn(),
  };
  const prisma = {
    user: { findUnique: jest.fn() },
    chatSession: { findFirst: jest.fn(), update: jest.fn() },
    chatParticipant: { upsert: jest.fn().mockResolvedValue({}) },
  };
  const jwt = { verifyAsync: jest.fn() };
  const redis = { exists: jest.fn() };

  beforeEach(() => {
    jest.resetAllMocks();
    jwt.verifyAsync.mockResolvedValue({ sub: userId, exp: 9999999999 });
    redis.exists.mockResolvedValue(0);
    prisma.user.findUnique.mockResolvedValue({ id: userId, status: 'ACTIVE' });
    prisma.chatSession.findFirst.mockResolvedValue({ id: conversationId });
    prisma.chatSession.update.mockResolvedValue({});
    prisma.chatParticipant.upsert.mockResolvedValue({});
    client = {
      handshake: { auth: { token: 'access-token' }, headers: {} },
      data: {},
      ...socketActions,
      rooms: new Set([`conversation:${conversationId}`]),
    } as unknown as Socket;
    gateway = new ChatGateway(
      chat as unknown as ChatService,
      prisma as unknown as PrismaService,
      jwt as unknown as JwtService,
      { get: () => 'test-secret' } as unknown as ConfigService,
      redis as unknown as RedisService,
    );
    gateway.server = {
      to: jest.fn().mockReturnValue({
        emit: socketActions.emit,
      }),
      emit: socketActions.emit,
      // sockets: new Map([['client', client]]),
    } as unknown as Namespace;
  });

  it('rejects revoked tokens before joining a room', async () => {
    redis.exists.mockResolvedValue(1);
    await expect(
      gateway.joinConversation(client, { conversationId }),
    ).rejects.toThrow('Unauthorized');
    expect(socketActions.join).not.toHaveBeenCalled();
  });

  it('rejects expired tokens', async () => {
    jwt.verifyAsync.mockRejectedValue(new Error('jwt expired'));
    await expect(
      gateway.joinConversation(client, { conversationId }),
    ).rejects.toThrow('Unauthorized');
  });

  it('denies outsiders access to message history', async () => {
    prisma.chatSession.findFirst.mockResolvedValue(null);
    await expect(
      gateway.getMessages(client, { conversationId, limit: 50, offset: 0 }),
    ).rejects.toThrow('Conversation access denied');
    expect(chat.getMessages).not.toHaveBeenCalled();
  });

  it('rejects an empty message without writing to the database', async () => {
    await expect(
      gateway.sendMessage(client, { conversationId, text: '  ' }),
    ).rejects.toThrow('Message text or file URL is required');
    expect(chat.saveMessage).not.toHaveBeenCalled();
  });

  it('uses the verified sender and delivers saved messages to authorized listeners', async () => {
    const dto = {
      conversationId,
      text: 'Hello',
    };
    const message = {
      id: 'message-1',
      ...dto,
      sessionId: conversationId,
      senderId: userId,
    };
    chat.saveMessage.mockResolvedValue(message);
    await expect(gateway.sendMessage(client, dto)).resolves.toEqual(message);
    expect(gateway.server.to).toHaveBeenCalledWith(
      `conversation:${conversationId}`,
    );
    expect(chat.saveMessage).toHaveBeenCalledWith(userId, dto);
    expect(socketActions.emit).toHaveBeenCalledWith('newMessage', message);
  });

  it('deactivates membership before leaving the conversation room', async () => {
    await expect(
      gateway.leaveConversation(client, { conversationId }),
    ).resolves.toEqual({ success: true, conversationId });

    expect(chat.leaveConversation).toHaveBeenCalledWith(conversationId, userId);
    expect(socketActions.leave).toHaveBeenCalledWith(
      `conversation:${conversationId}`,
    );
  });

  it('alerts only the members of the chat, never everyone, and not the sender', async () => {
    const reads = {
      members: jest.fn().mockResolvedValue([userId, 'partner-1', 'admin-1']),
      notificationFor: jest.fn().mockResolvedValue({ messageId: 'message-1' }),
      markRead: jest.fn().mockResolvedValue(undefined),
    };
    const to = jest.fn().mockReturnValue({ emit: socketActions.emit });
    const everyone = jest.fn();
    const withReads = new ChatGateway(
      chat as unknown as ChatService,
      prisma as unknown as PrismaService,
      jwt as unknown as JwtService,
      { get: () => 'test-secret' } as unknown as ConfigService,
      redis as unknown as RedisService,
      reads as unknown as ChatReadService,
    );
    withReads.server = { to, emit: everyone } as unknown as Namespace;
    const message = {
      id: 'message-1',
      sessionId: conversationId,
      orderId: 'order-1',
      senderId: userId,
      createdAt: new Date(),
    };

    withReads.publishMessage(
      message as unknown as Parameters<ChatGateway['publishMessage']>[0],
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(everyone).not.toHaveBeenCalled();
    const alerted = to.mock.calls.map((call: unknown[]) => call[0] as string);
    expect(alerted).toEqual(
      expect.arrayContaining(['user:partner-1', 'user:admin-1']),
    );
    const alerts = socketActions.emit.mock.calls.filter(
      (call: unknown[]) => call[0] === 'chatNotification',
    );
    expect(alerts).toHaveLength(2);
    expect(reads.markRead).toHaveBeenCalledWith(
      userId,
      conversationId,
      'order-1',
      message.createdAt,
    );
  });
});
