import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createSweep } from '../../common/sweep';
import {
  DELIVERY_AUTO_ACCEPT_DAYS,
  OrderDeliveryService,
} from './order-delivery.service';

/**
 * The clock behind "work the client never answered counts as accepted after three days" (owner, 2026-12-29).
 * Kept apart from the service so the rule itself can be unit tested without a timer.
 */
@Injectable()
export class OrderDeliveryScheduler {
  private readonly logger = new Logger(OrderDeliveryScheduler.name);
  private readonly sweep = createSweep(
    this.logger,
    `Digital order(s) accepted on their own after ${DELIVERY_AUTO_ACCEPT_DAYS} days`,
  );

  constructor(private readonly delivery: OrderDeliveryService) {}

  /** Three days is a slow clock: an hourly look is close enough and costs nothing. */
  @Cron(CronExpression.EVERY_HOUR)
  async tick(): Promise<void> {
    await this.sweep(() => this.delivery.autoAcceptOldDeliveries());
  }
}
