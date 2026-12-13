import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AllExceptionsFilter } from './all-exceptions.filter';

const run = (exception: unknown, requestId?: string) => {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const host = {
    getType: () => 'http',
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({
        method: 'POST',
        originalUrl: '/api/v1/orders/1/complete',
        requestId,
      }),
    }),
  };
  new AllExceptionsFilter().catch(exception, host as never);
  return { status: status.mock.calls[0]?.[0], body: json.mock.calls[0]?.[0] };
};

describe('AllExceptionsFilter', () => {
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  /*
   * The part that must not change. Every refusal the services already throw has to come out of the
   * filter with the same status and the same body, or the web app starts showing different errors.
   */
  describe('passes existing HttpExceptions through untouched', () => {
    const cases: Array<[string, HttpException, number]> = [
      [
        'BadRequest',
        new BadRequestException('This order already has a price'),
        400,
      ],
      [
        'Forbidden',
        new ForbiddenException('You are not part of this order'),
        403,
      ],
      ['NotFound', new NotFoundException('Order not found'), 404],
      ['Conflict', new ConflictException('Already answered'), 409],
    ];

    it.each(cases)('%s keeps its status and body', (_name, exception, code) => {
      const { status, body } = run(exception);
      expect(status).toBe(code);
      expect(body).toEqual(exception.getResponse());
    });

    it('keeps a validation pipe body, array message and all', () => {
      const pipeError = new BadRequestException({
        statusCode: 400,
        message: ['price must be a number'],
        error: 'Bad Request',
      });
      const { status, body } = run(pipeError);
      expect(status).toBe(400);
      expect(body).toEqual({
        statusCode: 400,
        message: ['price must be a number'],
        error: 'Bad Request',
      });
    });
  });

  describe('turns Prisma failures into a clean answer', () => {
    const prismaError = (code: string) =>
      new Prisma.PrismaClientKnownRequestError(
        `Unique constraint failed on the fields: (\`mobileNumber\`) on table \`User\``,
        { code, clientVersion: '6.19.3' },
      );

    it('maps a unique clash to 409 without naming the table', () => {
      const { status, body } = run(prismaError('P2002'));
      expect(status).toBe(HttpStatus.CONFLICT);
      expect(body.message).toBe('This already exists');
      expect(JSON.stringify(body)).not.toMatch(/User|mobileNumber|constraint/);
    });

    it('maps a missing record to 404', () => {
      expect(run(prismaError('P2025')).status).toBe(HttpStatus.NOT_FOUND);
    });

    it('maps a foreign key to 400', () => {
      const { status, body } = run(prismaError('P2003'));
      expect(status).toBe(HttpStatus.BAD_REQUEST);
      expect(body.message).toBe('This is still in use somewhere else');
    });

    it('maps any other Prisma code to 400, still without details', () => {
      const { status, body } = run(prismaError('P2016'));
      expect(status).toBe(HttpStatus.BAD_REQUEST);
      expect(JSON.stringify(body)).not.toMatch(/User|mobileNumber/);
    });
  });

  describe('everything else', () => {
    it('answers 500 and says nothing about the cause', () => {
      const { status, body } = run(
        new Error('connect ECONNREFUSED 10.0.0.5:5432'),
      );
      expect(status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(body.message).toBe('Something went wrong');
      expect(JSON.stringify(body)).not.toMatch(/ECONNREFUSED|10\.0\.0\.5/);
    });

    it('asks the client to retry when a transaction timed out', () => {
      const { status, body } = run(
        new Error('Transaction API error: timed out'),
      );
      expect(status).toBe(HttpStatus.SERVICE_UNAVAILABLE);
      expect(body.message).toBe('The server is busy, please try again');
    });

    it('survives something thrown that is not an Error at all', () => {
      expect(run('boom').status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(run(undefined).status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    });

    it('quotes the request id when the middleware set one', () => {
      expect(run(new Error('x'), 'abc-123').body.requestId).toBe('abc-123');
      expect(run(new Error('x')).body.requestId).toBeUndefined();
    });
  });

  /* Sockets have their own error channel: swallowing a WsException here would break the chat. */
  it('leaves non-http contexts alone', () => {
    const host = { getType: () => 'ws' };
    const error = new Error('socket');
    expect(() => new AllExceptionsFilter().catch(error, host as never)).toThrow(
      error,
    );
  });
});
