import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';

/**
 * Lets chat and calls work across more than one server process: every instance publishes its socket
 * events through Redis so a message reaches people connected to another instance.
 *
 * Uses ioredis, the same client `RedisService` uses. It used to use node-redis (`createClient`) here and
 * ioredis there — two clients for one job, both in the bundle, and two different sets of timeout and
 * retry behaviour to reason about when Redis misbehaves. `@socket.io/redis-adapter` takes either.
 *
 * `maxRetriesPerRequest: null` is required for a pub/sub client: with a number, ioredis gives up on
 * commands while it is reconnecting, which would silently drop socket events instead of waiting.
 */
export class RedisIoAdapter extends IoAdapter {
  private adapterConstructor!: ReturnType<typeof createAdapter>;
  private clients: Redis[] = [];

  async connectToRedis(): Promise<void> {
    const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
    const options = {
      connectTimeout: Number(process.env.REDIS_CONNECT_TIMEOUT_MS ?? 2000),
      maxRetriesPerRequest: null,
      // No keyPrefix here on purpose: the adapter's own channel names must match across instances, and
      // RedisService's prefix applies only to the keys it sets itself.
    } as const;

    const pubClient = new Redis(redisUrl, options);
    const subClient = pubClient.duplicate();
    this.clients = [pubClient, subClient];

    // `connect` resolves once the server answered, so a wrong URL fails here and main.ts logs it and
    // carries on with the in-memory adapter, exactly as before.
    await Promise.all([pubClient.ping(), subClient.ping()]);

    this.adapterConstructor = createAdapter(pubClient, subClient);
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, {
      ...options,
      cors: {
        origin: true,
        credentials: true,
      },
    }) as Server;
    server.adapter(this.adapterConstructor);

    return server;
  }

  /** Closes both clients, so a shutdown does not leave two connections behind. */
  async close(): Promise<void> {
    await Promise.all(
      this.clients.map((client) => client.quit().catch(() => undefined)),
    );
    this.clients = [];
  }
}
