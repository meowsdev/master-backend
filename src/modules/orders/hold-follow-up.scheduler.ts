import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { FOLLOW_UP_WINDOW_MS, recordMissIfDue, RUNNING_STATUSES } from './hold-follow-up';

/*
 * Every 5 minutes: a provider's follow-up whose slot is over, with the order still held and the time not moved, is
 * recorded as missed (it counts in their punctuality) and becomes the counselor's to handle (owner, 2026-12-08). The
 * order stays held with the same time, so staff see it overdue in their list.
 */
@Injectable()
export class HoldFollowUpScheduler {
  private readonly logger = new Logger(HoldFollowUpScheduler.name);
  private isRunning = false;

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async sweep(now = new Date()): Promise<number> {
    if (this.isRunning) return 0;
    this.isRunning = true;
    let missed = 0;
    try {
      const due = await this.prisma.order.findMany({
        where: {
          isOnHold: true,
          followUpByWorker: true,
          orderStatus: { in: RUNNING_STATUSES },
          followUpAt: { lte: new Date(now.getTime() - FOLLOW_UP_WINDOW_MS) },
        },
        select: { id: true, providerId: true, isOnHold: true, followUpAt: true, followUpByWorker: true, orderStatus: true },
        take: 200,
      });
      for (const order of due) {
        try {
          if (await recordMissIfDue(this.prisma, order, now)) missed += 1;
          // Only if nobody moved it meanwhile.
          await this.prisma.order.updateMany({ where: { id: order.id, followUpAt: order.followUpAt, followUpByWorker: true }, data: { followUpByWorker: false } });
        } catch (error) {
          this.logger.warn(`Follow-up miss for order ${order.id} failed: ${(error as Error).message}`);
        }
      }
      if (missed > 0) this.logger.log(`Recorded ${missed} missed follow-up(s)`);
    } catch (error) {
      this.logger.warn(`Follow-up sweep failed: ${(error as Error).message}`);
    } finally {
      this.isRunning = false;
    }
    return missed;
  }
}
