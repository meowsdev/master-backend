jest.mock('@nestjs/jwt', () => ({ JwtService: class JwtService {} }));

import { ChatGateway } from './chat.gateway';
import { ChatService } from './chat.service';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../../redis/redis.service';
import { Namespace } from 'socket.io';
import { userRoom } from './user-presence';

/*
 * Presence is read off the socket rooms, so these tests set the rooms a socket.io adapter would hold and check
 * the answer: a room with somebody in it means that person is connected.
 */
describe('ChatGateway presence', () => {
  const gatewayWithRooms = (rooms: Map<string, Set<string>>) => {
    const gateway = new ChatGateway(
      {} as unknown as ChatService,
      {} as unknown as PrismaService,
      {} as unknown as JwtService,
      { get: () => 'test-secret' } as unknown as ConfigService,
      {} as unknown as RedisService,
    );
    gateway.server = { adapter: { rooms } } as unknown as Namespace;
    return gateway;
  };

  it('calls somebody with an open socket online', () => {
    const gateway = gatewayWithRooms(
      new Map([[userRoom('u1'), new Set(['socket-a'])]]),
    );
    expect(gateway.isUserOnline('u1')).toBe(true);
  });

  it('calls somebody with no room offline', () => {
    const gateway = gatewayWithRooms(new Map());
    expect(gateway.isUserOnline('u1')).toBe(false);
  });

  it('calls an empty room offline: the last tab closed', () => {
    const gateway = gatewayWithRooms(
      new Map([[userRoom('u1'), new Set<string>()]]),
    );
    expect(gateway.isUserOnline('u1')).toBe(false);
  });

  it('answers for a whole list in one call, and only about who was asked', () => {
    const gateway = gatewayWithRooms(
      new Map([
        [userRoom('u1'), new Set(['a'])],
        [userRoom('u3'), new Set(['b', 'c'])],
      ]),
    );
    expect(gateway.onlineUserIds(['u1', 'u2'])).toEqual(new Set(['u1']));
  });

  it('says offline rather than throwing when the server is not up yet', () => {
    const gateway = gatewayWithRooms(new Map());
    gateway.server = undefined as unknown as Namespace;
    expect(gateway.isUserOnline('u1')).toBe(false);
    expect(gateway.onlineUserIds(['u1'])).toEqual(new Set());
  });
});
