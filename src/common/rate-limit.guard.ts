import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  SetMetadata,
  applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { RedisService } from '../redis/redis.service';

export const RATE_LIMIT_KEY = 'rateLimit';

export interface RateLimit {
  /** How many requests one caller may make inside the window. */
  limit: number;
  /** The window, in seconds. */
  windowSeconds: number;
}

/**
 * Caps how often one IP may call a route.
 *
 * Only the OTP routes had any limit; `verify-otp`, `specialist-login` and `refresh` had none, so a code
 * could be guessed as fast as the network allows. Built on the Redis that is already here rather than on
 * `@nestjs/throttler`, so there is no new dependency and the count is shared if the app ever runs on more
 * than one instance.
 *
 * Fails OPEN. If Redis is unreachable the request goes through, exactly as the logout blacklist does
 * (AGENTS.md section 4): a down cache must never lock real clients out of a live app. The limits below
 * are deliberately far above what a person does and far below what a script does.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new Logger(RateLimitGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;

    const rule = this.reflector.getAllAndOverride<RateLimit>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!rule) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const who = callerKey(request);
    const route = `${request.method}:${request.route?.path ?? request.path}`;
    const key = `ratelimit:${route}:${who}`;

    let count: number;
    try {
      count = await this.redis.incr(key);
      if (count === 1) await this.redis.expire(key, rule.windowSeconds);
    } catch (error) {
      this.logger.warn(
        `Rate limit not counted (Redis unreachable): ${error instanceof Error ? error.message : String(error)}`,
      );
      return true;
    }

    if (count > rule.limit) {
      let retryAfter = rule.windowSeconds;
      try {
        const ttl = await this.redis.ttl(key);
        if (ttl > 0) retryAfter = ttl;
      } catch {
        // keep the window as the hint
      }
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many attempts, please try again in a little while',
          retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}

/** The caller: the signed-in user when there is one, otherwise their IP (proxy header first). */
function callerKey(request: Request): string {
  const user = (request as Request & { user?: { id?: string } }).user;
  if (user?.id) return `u:${user.id}`;
  const forwarded = request.headers['x-forwarded-for'];
  const ip =
    (typeof forwarded === 'string'
      ? forwarded.split(',')[0].trim()
      : undefined) ||
    request.ip ||
    request.socket?.remoteAddress ||
    'unknown';
  return `ip:${ip}`;
}

/**
 * @example @RateLimited(10, 60)   // ten a minute from one caller
 */
export const RateLimited = (limit: number, windowSeconds: number) =>
  applyDecorators(SetMetadata(RATE_LIMIT_KEY, { limit, windowSeconds }));
