import { RequestContextMiddleware } from './request-context.middleware';

type Listener = () => void;

const call = (
  req: Partial<{
    method: string;
    originalUrl: string;
    headers: Record<string, unknown>;
  }>,
  statusCode = 200,
) => {
  const listeners: Record<string, Listener> = {};
  const setHeader = jest.fn();
  const next = jest.fn();
  const request = { method: 'GET', headers: {}, ...req } as never;
  const response = {
    statusCode,
    setHeader,
    on: (event: string, fn: Listener) => {
      listeners[event] = fn;
    },
  } as never;

  new RequestContextMiddleware().use(request, response, next);
  return {
    next,
    setHeader,
    request: request as unknown as { requestId?: string },
    finish: () => listeners.finish?.(),
    hasFinishListener: () => Boolean(listeners.finish),
  };
};

describe('RequestContextMiddleware', () => {
  afterEach(() => {
    delete process.env.SLOW_REQUEST_MS;
    jest.restoreAllMocks();
  });

  /* Forgetting next() is the classic middleware bug: the request would hang until the browser gives up. */
  it('always calls next()', () => {
    expect(call({ originalUrl: '/api/v1/orders' }).next).toHaveBeenCalledTimes(
      1,
    );
    expect(call({ originalUrl: '/uploads/a.png' }).next).toHaveBeenCalledTimes(
      1,
    );
  });

  it('gives the request an id and echoes it back', () => {
    const { setHeader, request } = call({ originalUrl: '/api/v1/orders' });
    expect(request.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(setHeader).toHaveBeenCalledWith('x-request-id', request.requestId);
  });

  it('keeps an id the caller already sent, so one id spans the whole hop', () => {
    const { request, setHeader } = call({
      originalUrl: '/api/v1/orders',
      headers: { 'x-request-id': 'from-the-proxy' },
    });
    expect(request.requestId).toBe('from-the-proxy');
    expect(setHeader).toHaveBeenCalledWith('x-request-id', 'from-the-proxy');
  });

  it('truncates an over-long incoming id instead of logging it whole', () => {
    const { request } = call({
      originalUrl: '/api/v1/orders',
      headers: { 'x-request-id': 'x'.repeat(500) },
    });
    expect(request.requestId).toHaveLength(64);
  });

  it('ignores a non-string id header', () => {
    const { request } = call({
      originalUrl: '/api/v1/orders',
      headers: { 'x-request-id': ['a', 'b'] },
    });
    expect(request.requestId).toHaveLength(36);
  });

  it('does not watch static files or the docs', () => {
    expect(call({ originalUrl: '/uploads/x.png' }).hasFinishListener()).toBe(
      false,
    );
    expect(call({ originalUrl: '/api/docs' }).hasFinishListener()).toBe(false);
    expect(call({ originalUrl: '/api/v1/orders' }).hasFinishListener()).toBe(
      true,
    );
  });

  it('stays silent for a fast, successful request', () => {
    const logged: string[] = [];
    jest
      .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
      .mockImplementation(((m: string) => logged.push(m)) as never);
    jest
      .spyOn(require('@nestjs/common').Logger.prototype, 'error')
      .mockImplementation(((m: string) => logged.push(m)) as never);

    call({ originalUrl: '/api/v1/orders' }, 200).finish();
    expect(logged).toEqual([]);
  });

  it('warns about a failed request and shouts about a 500', () => {
    const warned: string[] = [];
    const errored: string[] = [];
    jest
      .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
      .mockImplementation(((m: string) => warned.push(m)) as never);
    jest
      .spyOn(require('@nestjs/common').Logger.prototype, 'error')
      .mockImplementation(((m: string) => errored.push(m)) as never);

    call({ originalUrl: '/api/v1/orders', method: 'POST' }, 403).finish();
    expect(warned[0]).toContain('POST /api/v1/orders 403');

    call({ originalUrl: '/api/v1/orders' }, 500).finish();
    expect(errored[0]).toContain('/api/v1/orders 500');
  });

  it('warns about a slow request even when it succeeded', () => {
    process.env.SLOW_REQUEST_MS = '0';
    const warned: string[] = [];
    jest
      .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
      .mockImplementation(((m: string) => warned.push(m)) as never);

    call({ originalUrl: '/api/v1/orders' }, 200).finish();
    expect(warned[0]).toMatch(/\/api\/v1\/orders 200 \d+ms/);
  });
});
