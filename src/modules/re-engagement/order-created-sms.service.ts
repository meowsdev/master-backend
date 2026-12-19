import { Injectable, Logger, Optional } from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { SmsService } from '../sms/sms.service';
import { getSmsConfig } from '../sms/sms.config';
import { orderCreatedSms } from '../sms/sms-templates';
import { appReachSelect, isReachableInApp } from './app-reach';

/**
 * Tells a client by SMS that an order now exists for them, but **only when the app cannot reach them at all**
 * (owner, 2026-12-19): a number that is not in the database yet, one nobody has ever verified by OTP, or a client
 * who has logged out. A registered, verified, signed-in client is told the way everyone else is — the bell and the
 * order chat — and gets no SMS, whether or not their app happens to be open this minute.
 *
 * Why SMS is the last resort and not a second channel: it costs money on every send and reads as spam to somebody
 * who is already in the app. The one question worth asking is whether any in-app path arrives (app-reach.ts).
 *
 * Like every other notice, this runs after the order is already saved. It never throws and nothing waits for the
 * gateway, so a dead SMS balance can never fail or slow down placing an order.
 */
@Injectable()
export class OrderCreatedSmsService {
  private readonly logger = new Logger(OrderCreatedSmsService.name);

  constructor(
    private readonly prisma: PrismaService,
    // Optional so a test building this by hand still works; the module always provides it.
    @Optional() private readonly sms?: SmsService,
  ) {}

  /** Fire and forget from wherever an order was just created. Logs and swallows anything that goes wrong. */
  async tellClient(orderId: string): Promise<void> {
    try {
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        select: {
          referenceCode: true,
          client: {
            select: {
              user: {
                select: {
                  mobileNumber: true,
                  status: true,
                  ...appReachSelect(),
                },
              },
            },
          },
        },
      });
      const client = order?.client?.user;
      if (!order || !client) return;
      // Banned or blocked: staff stopped this account on purpose, so nothing is sent to it.
      if (client.status !== UserStatus.ACTIVE) return;
      if (isReachableInApp(client)) return;

      const { brandName, webUrl } = getSmsConfig();
      if (!webUrl) {
        this.logger.warn(
          `No website address is set (SMS_LINK_URL / FRONTEND_ORIGINS), so order #${order.referenceCode} was not sent by SMS`,
        );
        return;
      }
      await this.sms?.send({
        purpose: 'ORDER_CREATED',
        to: client.mobileNumber,
        text: orderCreatedSms(brandName, order.referenceCode, webUrl),
      });
    } catch (error) {
      this.logger.warn(
        `Order SMS not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
