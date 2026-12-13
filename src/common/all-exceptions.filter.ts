import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';

/**
 * The last thing that runs when something goes wrong.
 *
 * Without it, anything a service threw that was not an `HttpException` reached Nest's default handler,
 * which answers 500 — and a Prisma error carries the table name, the column and the constraint in its
 * message. On a live app that is a map of the database handed to whoever triggered it.
 *
 * What this does NOT change: an `HttpException` (every `BadRequestException`,
 * `ForbiddenException`, `NotFoundException` the code already throws) is passed through with its own
 * status and its own body, untouched. The web app sees exactly what it saw before. Only the errors
 * that used to leak get a clean answer instead.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  catch(exception: unknown, host: ArgumentsHost): void {
    // Sockets have their own error channel; touching them here would break the chat.
    if (host.getType() !== 'http') throw exception;

    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<Request>();

    // Already a deliberate answer: keep its status and body byte for byte.
    if (exception instanceof HttpException) {
      response.status(exception.getStatus()).json(exception.getResponse());
      return;
    }

    const mapped = mapKnownError(exception);
    const requestId = (request as { requestId?: string }).requestId;

    // The full error goes to the server log, with what was being asked, so it stays diagnosable.
    this.logger.error(
      `${request.method} ${request.originalUrl} -> ${mapped.status}${requestId ? ` [${requestId}]` : ''}: ${
        exception instanceof Error ? exception.message : String(exception)
      }`,
      exception instanceof Error ? exception.stack : undefined,
    );

    response.status(mapped.status).json({
      statusCode: mapped.status,
      message: mapped.message,
      // Lets someone reading the log find this exact failure from a screenshot.
      ...(requestId ? { requestId } : {}),
    });
  }
}

/**
 * Prisma's own failures, as the status the caller should have got all along. The messages say what
 * happened without naming a table, a column or a constraint.
 */
function mapKnownError(exception: unknown): {
  status: number;
  message: string;
} {
  if (exception instanceof Prisma.PrismaClientKnownRequestError) {
    switch (exception.code) {
      case 'P2002': // unique constraint
        return { status: HttpStatus.CONFLICT, message: 'This already exists' };
      case 'P2025': // record required but not found
        return { status: HttpStatus.NOT_FOUND, message: 'Not found' };
      case 'P2003': // foreign key
      case 'P2014': // required relation violated
        return {
          status: HttpStatus.BAD_REQUEST,
          message: 'This is still in use somewhere else',
        };
      default:
        return {
          status: HttpStatus.BAD_REQUEST,
          message: 'That request could not be completed',
        };
    }
  }

  if (exception instanceof Prisma.PrismaClientValidationError)
    return { status: HttpStatus.BAD_REQUEST, message: 'Invalid request' };

  // A write that waited too long, usually a lock. Telling the client to retry is honest and useful.
  if (
    exception instanceof Error &&
    /transaction|timeout|timed out/i.test(exception.message)
  )
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      message: 'The server is busy, please try again',
    };

  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Something went wrong',
  };
}
