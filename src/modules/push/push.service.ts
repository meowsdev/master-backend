import { Injectable, Logger } from '@nestjs/common';
import webpush from 'web-push';
import { PrismaService } from '../../prisma/prisma.service';
import { pushConfig, type PushConfig } from './push.config';
import type { PushNotification, PushSender } from './push-sender';

/** A browser that has stopped accepting pushes answers with one of these: its address is dead, so delete it. */
const GONE = [404, 410];

/** How many browsers one person is remembered on. Past this, the ones they have not used go. */
const MAX_DEVICES_PER_PERSON = 20;

export interface SubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
}

/**
 * Notifications that arrive with the app closed.
 *
 * A page can only show a notification while it is open; close the tab and its code is gone. The browser itself,
 * however, keeps running: once a person agrees, the browser gives the site an address (an "endpoint") on its
 * maker's push server, and a message sent there wakes the site's service worker, which shows the notification —
 * tab closed, and even with the browser's window shut (owner, 2026-12-19).
 *
 * Deliberately **not** sent to someone whose app is open: their page already shows the alert itself (the toast,
 * the sound, `new Notification`), so a push as well would be the same news twice. The caller asks `UserPresence`
 * and only calls here when the person is away — see `ChatGateway.notifyMembers` and `NotificationsService.notify`.
 *
 * Everything here is best effort. Nothing it does can undo or block the order, payment or message that raised it.
 */
@Injectable()
export class PushService implements PushSender {
  private readonly logger = new Logger(PushService.name);
  private readonly config: PushConfig | null;

  constructor(private readonly prisma: PrismaService) {
    this.config = pushConfig();
    if (this.config) {
      webpush.setVapidDetails(
        this.config.subject,
        this.config.publicKey,
        this.config.privateKey,
      );
    } else {
      this.logger.log(
        'Push notifications are off: set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY to turn them on.',
      );
    }
  }

  /** The key the browser needs to subscribe. Null means push is off and the browser should not ask. */
  publicKey(): string | null {
    return this.config?.publicKey ?? null;
  }

  /** The browser agreed: remember where to reach it. Agreeing again from the same browser updates the row. */
  async save(userId: string, input: SubscriptionInput) {
    await this.prisma.pushSubscription.upsert({
      where: { endpoint: input.endpoint },
      create: {
        userId,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
      },
      // The same browser can be handed to another person (one computer, two accounts): the row follows the
      // person who agreed last, so the previous account stops receiving on it.
      update: {
        userId,
        p256dh: input.p256dh,
        auth: input.auth,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
        lastUsedAt: new Date(),
      },
    });
    await this.forgetOldest(userId);
    return { saved: true };
  }

  /**
   * The mobile app's own address: the token FCM gave this phone. It is kept in
   * the same table as a browser's, told apart by `provider`, because it answers
   * the same question — where do we reach this person with the app closed.
   *
   * The token is Google's handle for the device, so it carries no keys: the
   * send is signed by the server's service-account key instead. Nothing sends
   * to it yet (that key is not on this server), but the phone is remembered
   * from today, so no one has to sign in again when it is.
   */
  async saveDevice(userId: string, token: string, platform?: string | null) {
    await this.prisma.pushSubscription.upsert({
      where: { endpoint: token },
      create: {
        userId,
        endpoint: token,
        provider: 'FCM',
        userAgent: platform?.slice(0, 300) ?? null,
      },
      // One phone handed to another account: the row follows whoever signed in
      // last, exactly as a shared browser does.
      update: {
        userId,
        provider: 'FCM',
        userAgent: platform?.slice(0, 300) ?? null,
        lastUsedAt: new Date(),
      },
    });
    await this.forgetOldest(userId);
    return { saved: true };
  }

  /** Signed out, or notifications turned off on that phone. */
  async removeDevice(userId: string, token: string) {
    const { count } = await this.prisma.pushSubscription.deleteMany({
      where: { userId, endpoint: token, provider: 'FCM' },
    });
    return { removed: count };
  }

  /** The person turned notifications off. No address given: every browser of theirs. */
  async remove(userId: string, endpoint?: string) {
    const { count } = await this.prisma.pushSubscription.deleteMany({
      where: { userId, ...(endpoint ? { endpoint } : {}) },
    });
    return { removed: count };
  }

  async sendToUser(userId: string, notification: PushNotification) {
    if (!this.config) return;
    try {
      const devices = await this.prisma.pushSubscription.findMany({
        where: { userId, provider: 'WEB' },
        select: { id: true, endpoint: true, p256dh: true, auth: true },
      });
      if (devices.length === 0) return;
      const payload = JSON.stringify({
        title: notification.title,
        body: notification.body ?? '',
        tag: notification.tag ?? 'supeer',
        url: notification.url ?? '/',
      });
      const dead: string[] = [];
      await Promise.all(
        devices.map(async (device) => {
          if (!device.p256dh || !device.auth) return;
          try {
            await webpush.sendNotification(
              {
                endpoint: device.endpoint,
                keys: { p256dh: device.p256dh, auth: device.auth },
              },
              payload,
              { TTL: 1800 },
            );
          } catch (error: unknown) {
            const status = (error as { statusCode?: number })?.statusCode;
            if (status && GONE.includes(status)) dead.push(device.id);
            else
              this.logger.warn(
                `Push to one device failed (${status ?? 'no status'}): ${
                  error instanceof Error ? error.message : String(error)
                }`,
              );
          }
        }),
      );
      if (dead.length)
        await this.prisma.pushSubscription.deleteMany({
          where: { id: { in: dead } },
        });
    } catch (error: unknown) {
      this.logger.warn(
        `Push not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** One person's browsers, newest kept: an old laptop they will never open again is not worth a push. */
  private async forgetOldest(userId: string) {
    const extra = await this.prisma.pushSubscription.findMany({
      where: { userId },
      orderBy: { lastUsedAt: 'desc' },
      skip: MAX_DEVICES_PER_PERSON,
      select: { id: true },
    });
    if (extra.length)
      await this.prisma.pushSubscription.deleteMany({
        where: { id: { in: extra.map((row) => row.id) } },
      });
  }
}
