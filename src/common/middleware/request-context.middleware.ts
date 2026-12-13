import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

/** How slow a request has to be before it is worth a log line. Overridable per server. */
const slowRequestMs = () => Number(process.env.SLOW_REQUEST_MS ?? 1000);

/** Paths whose requests are never logged: static files and the health check would drown the rest. */
const QUIET_PREFIXES = ['/uploads', '/api/docs'];

/**
 * The backend's first and only Nest middleware.
 *
 * Two jobs that belong before anything else looks at the request:
 *
 * 1. Give every request an id, echo it in `x-request-id`, and hang it on the request so
 *    `AllExceptionsFilter` can quote it. Someone reporting "it failed at 3pm" then points at one line.
 * 2. Log the slow ones and the failed ones. Nothing measured how long a request took, so "the orders
 *    page is slow" could not be answered with a number.
 *
 * It is middleware and not an interceptor on purpose: it needs no `req.user` and no response body, and
 * running first means its timer covers the guards and the validation pipe too — which is where an
 * unindexed query in `JwtStrategy` would show up.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  use(req: Request, res: Response, next: NextFunction): void {
    const incoming = req.headers['x-request-id'];
    const id =
      (typeof incoming === 'string' && incoming.slice(0, 64)) || randomUUID();
    (req as Request & { requestId: string }).requestId = id;
    res.setHeader('x-request-id', id);

    const url = req.originalUrl ?? req.url ?? '';
    if (QUIET_PREFIXES.some((prefix) => url.startsWith(prefix))) {
      next();
      return;
    }

    const startedAt = Date.now();
    // 'finish' and not a wrapped res.send: this way the timing includes streaming the body out,
    // and nothing in the response path is replaced.
    res.on('finish', () => {
      const ms = Date.now() - startedAt;
      const line = `${req.method} ${url} ${res.statusCode} ${ms}ms [${id}]`;
      if (res.statusCode >= 500) this.logger.error(line);
      else if (res.statusCode >= 400 || ms >= slowRequestMs())
        this.logger.warn(line);
    });

    next();
  }
}
