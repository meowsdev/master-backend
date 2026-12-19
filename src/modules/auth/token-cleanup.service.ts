import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CLEARED_CODE } from './otp.service';
import { PrismaService } from '../../prisma/prisma.service';
import { DAY_MS } from '../../common/time';
import { createSweep } from '../../common/sweep';

// Revoked rows are kept briefly so reuse detection still recognises them.
const REVOKED_RETENTION_MS = 30 * DAY_MS;

@Injectable()
export class TokenCleanupService {
  private readonly logger = new Logger(TokenCleanupService.name);
  /*
   * These two crons had no error handling at all. A database hiccup at 3am threw out of the cron
   * handler, where nothing catches it: an unhandled rejection, which modern Node turns into a crash.
   */
  private readonly tokenSweep = createSweep(
    this.logger,
    'Deleted stale refresh token(s)',
  );
  private readonly otpSweep = createSweep(
    this.logger,
    'Cleared expired OTP code(s)',
  );

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async deleteStaleRefreshTokens(): Promise<number> {
    return this.tokenSweep(async () => {
      const now = new Date();
      const { count } = await this.prisma.refreshToken.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: now } },
            {
              revokedAt: { lt: new Date(now.getTime() - REVOKED_RETENTION_MS) },
            },
          ],
        },
      });
      return count;
    });
  }

  /** A code nobody entered must not sit in the database after it expires either. */
  @Cron(CronExpression.EVERY_HOUR)
  async clearExpiredOtpCodes(): Promise<number> {
    return this.otpSweep(async () => {
      const { count } = await this.prisma.otpRequest.updateMany({
        where: { codeHash: { not: null }, expiresAt: { lt: new Date() } },
        data: { ...CLEARED_CODE },
      });
      return count;
    });
  }
}
