import { HttpStatus, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RateLimitGuard, RATE_LIMIT_KEY } from './rate-limit.guard';
import type { RedisService } from '../redis/redis.service';

const context = (
  rule: { limit: number; windowSeconds: number } | undefined,
  request: Record<string, unknown> = {},
) => {
  const reflector = {
    getAllAndOverride: (key: string) =>
      key === RATE_LIMIT_KEY ? rule : undefined,
  } as unknown as Reflector;
  const ctx = {
    getType: () => 'http',
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({
        method: 'POST',
        path: '/auth/verify-otp',
        ip: '1.2.3.4',
        headers: {},
        socket: {},
        ...request,
      }),
    }),
  };
  return { reflector, ctx: ctx as never };
};

const redisOf = (over: Partial<RedisService> = {}) =>
  ({
    incr: jest.fn().mockResolvedValue(1),
    expire: jest.fn().mockResolvedValue(1),
    ttl: jest.fn().mockResolvedValue(60),
    ...over,
  }) as unknown as RedisService;

describe('RateLimitGuard', () => {
  beforeEach(() =>
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {}),
  );
  afterEach(() => jest.restoreAllMocks());

  it('lets a route with no rule through without touching Redis', async () => {
    const redis = redisOf();
    const { reflector, ctx } = context(undefined);
    await expect(
      new RateLimitGuard(reflector, redis).canActivate(ctx),
    ).resolves.toBe(true);
    expect(redis.incr).not.toHaveBeenCalled();
  });

  it('counts the first call and sets the window', async () => {
    const redis = redisOf();
    const { reflector, ctx } = context({ limit: 5, windowSeconds: 60 });
    await expect(
      new RateLimitGuard(reflector, redis).canActivate(ctx),
    ).resolves.toBe(true);
    expect(redis.incr).toHaveBeenCalledWith(
      expect.stringContaining('ratelimit:POST:/auth/verify-otp:ip:1.2.3.4'),
    );
    expect(redis.expire).toHaveBeenCalledWith(expect.any(String), 60);
  });

  it('allows exactly up to the limit', async () => {
    const redis = redisOf({ incr: jest.fn().mockResolvedValue(5) });
    const { reflector, ctx } = context({ limit: 5, windowSeconds: 60 });
    await expect(
      new RateLimitGuard(reflector, redis).canActivate(ctx),
    ).resolves.toBe(true);
  });

  it('refuses the one past the limit with 429 and a retryAfter', async () => {
    const redis = redisOf({
      incr: jest.fn().mockResolvedValue(6),
      ttl: jest.fn().mockResolvedValue(42),
    });
    const { reflector, ctx } = context({ limit: 5, windowSeconds: 60 });
    await expect(
      new RateLimitGuard(reflector, redis).canActivate(ctx),
    ).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
      response: { retryAfter: 42 },
    });
  });

  /*
   * The rule that matters most on a live app: a Redis outage must never stop real clients from
   * logging in. Same decision as the logout blacklist.
   */
  it('fails open when Redis is unreachable', async () => {
    const redis = redisOf({
      incr: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    });
    const { reflector, ctx } = context({ limit: 1, windowSeconds: 60 });
    await expect(
      new RateLimitGuard(reflector, redis).canActivate(ctx),
    ).resolves.toBe(true);
  });

  it('counts a signed-in person by id, not by shared office IP', async () => {
    const redis = redisOf();
    const { reflector, ctx } = context(
      { limit: 5, windowSeconds: 60 },
      { user: { id: 'u-1' } },
    );
    await new RateLimitGuard(reflector, redis).canActivate(ctx);
    expect(redis.incr).toHaveBeenCalledWith(expect.stringContaining('u:u-1'));
  });

  it('reads the real client IP from x-forwarded-for behind a proxy', async () => {
    const redis = redisOf();
    const { reflector, ctx } = context(
      { limit: 5, windowSeconds: 60 },
      { headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' } },
    );
    await new RateLimitGuard(reflector, redis).canActivate(ctx);
    expect(redis.incr).toHaveBeenCalledWith(
      expect.stringContaining('ip:203.0.113.9'),
    );
  });

  it('ignores non-http contexts', async () => {
    const redis = redisOf();
    const { reflector } = context({ limit: 1, windowSeconds: 60 });
    const wsCtx = { getType: () => 'ws' } as never;
    await expect(
      new RateLimitGuard(reflector, redis).canActivate(wsCtx),
    ).resolves.toBe(true);
  });
});
