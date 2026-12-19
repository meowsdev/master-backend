import { Inject, Injectable, Logger } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  effectiveCommissionRate,
  readPlatformOrderCommission,
} from '../orders/orders.helpers';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import type { UserEventPublisher } from '../order-dispatch/user-events';
import { DAY_MS } from '../../common/time';

/** Days between two automatic reminders to the same partner. */
export const reminderIntervalDays = () =>
  Number(process.env.DUE_REMINDER_INTERVAL_DAYS) || 3;
/** The daily automatic run can be switched off with DUE_AUTO_REMINDERS=off. */
const autoRemindersOn = () => process.env.DUE_AUTO_REMINDERS !== 'off';

const taka = (amount: number) =>
  `৳${Math.round(amount).toLocaleString('en-IN')}`;

export function defaultDueMessage(due: number): string {
  return (
    `Your platform due is ${taka(due)}. The platform is owed this as commission on the jobs you took in cash. ` +
    'Tap "Pay Now" at the top of the app and pay with bKash, Nagad or a card. Until the due is paid you cannot take new orders.'
  );
}

/** Staff may write their own words; the amount is always added so the partner sees exactly what they owe. */
export function customDueMessage(text: string, due: number): string {
  return `${text.trim()}\n\nYour due: ${taka(due)}`;
}

/**
 * Due list and reminders. A partner with a negative wallet owes the platform the commission of their cash jobs.
 * A reminder goes two ways: a message in their Support chat (it stays, with an unread badge) and a live
 * `dueReminder` event to any app they have open. Staff send them from the Dues tab; a daily run reminds anyone
 * still owing who has not been reminded for reminderIntervalDays(). Every reminder is logged (DueReminder).
 * There is no SMS gateway yet; when one exists it belongs in send().
 */
@Injectable()
export class DueReminderService {
  private readonly logger = new Logger(DueReminderService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(USER_EVENT_PUBLISHER) private readonly events: UserEventPublisher,
  ) {}

  /** Every partner who owes, the largest due first, with when they were last reminded. */
  async listDues() {
    const partners = await this.prisma.partnerProfile.findMany({
      where: { walletBalance: { lt: 0 } },
      orderBy: { walletBalance: 'asc' },
      select: {
        id: true,
        companyName: true,
        walletBalance: true,
        isBlockedForNegative: true,
        commissionRate: true,
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            mobileNumber: true,
            profilePhoto: true,
            status: true,
          },
        },
        dueReminders: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { createdAt: true, isAutomatic: true },
        },
        _count: { select: { dueReminders: true } },
      },
    });

    const globalRate = await readPlatformOrderCommission(this.prisma);
    const rows = partners.map((partner) => ({
      partnerId: partner.id,
      userId: partner.user.id,
      name:
        partner.companyName ||
        partner.user.name ||
        partner.user.username ||
        partner.user.mobileNumber,
      mobileNumber: partner.user.mobileNumber,
      profilePhoto: partner.user.profilePhoto,
      accountStatus: partner.user.status,
      dueAmount: -Number(partner.walletBalance),
      isBlocked: partner.isBlockedForNegative,
      commissionRate: effectiveCommissionRate(
        partner.commissionRate,
        globalRate,
      ),
      lastReminderAt: partner.dueReminders[0]?.createdAt ?? null,
      lastReminderWasAutomatic: partner.dueReminders[0]?.isAutomatic ?? null,
      reminderCount: partner._count.dueReminders,
    }));
    return {
      totalDue: rows.reduce((sum, row) => sum + row.dueAmount, 0),
      count: rows.length,
      reminderIntervalDays: reminderIntervalDays(),
      isAutoReminderOn: autoRemindersOn(),
      partners: rows,
    };
  }

  /** One partner's reminder history, newest first. */
  history(partnerId: string) {
    return this.prisma.dueReminder.findMany({
      where: { partnerId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
  }

  /**
   * Staff remind the chosen partners, or everyone who owes when none are chosen. Partners who no longer owe
   * are skipped. Returns how many were reminded.
   */
  async remind(
    actorId: string | null,
    options: { partnerIds?: string[]; message?: string } = {},
  ) {
    const partners = await this.prisma.partnerProfile.findMany({
      where: {
        walletBalance: { lt: 0 },
        ...(options.partnerIds?.length
          ? { id: { in: options.partnerIds } }
          : {}),
      },
      select: { id: true, walletBalance: true, userId: true },
    });
    const senderId = actorId ?? (await this.systemSenderId());

    let sent = 0;
    for (const partner of partners) {
      const due = -Number(partner.walletBalance);
      const message = options.message?.trim()
        ? customDueMessage(options.message, due)
        : defaultDueMessage(due);
      try {
        await this.send({
          partnerId: partner.id,
          userId: partner.userId,
          due,
          message,
          senderId,
          sentById: actorId,
        });
        sent += 1;
      } catch (error) {
        this.logger.warn(
          `Could not remind partner ${partner.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return {
      sent,
      skipped: (options.partnerIds?.length ?? partners.length) - sent,
    };
  }

  /** The daily run (DueReminderScheduler, 10 AM): everyone still owing who was not reminded within the interval. */
  async remindDueAutomatically(now = new Date()) {
    if (!autoRemindersOn()) return { sent: 0, skipped: 0 };
    const since = new Date(now.getTime() - reminderIntervalDays() * DAY_MS);
    const due = await this.prisma.partnerProfile.findMany({
      where: {
        walletBalance: { lt: 0 },
        dueReminders: { none: { createdAt: { gt: since } } },
      },
      select: { id: true },
    });
    if (due.length === 0) return { sent: 0, skipped: 0 };
    const result = await this.remind(null, {
      partnerIds: due.map((partner) => partner.id),
    });
    this.logger.log(`Automatic due reminders: ${result.sent} sent`);
    return result;
  }

  private async send(input: {
    partnerId: string;
    userId: string;
    due: number;
    message: string;
    senderId: string | null;
    sentById: string | null;
  }) {
    await this.prisma.$transaction(async (tx) => {
      // The Support chat keeps it: the partner sees it there (unread) even if they were offline.
      if (input.senderId) {
        const thread = await tx.supportThread.upsert({
          where: { memberId: input.userId },
          update: { updatedAt: new Date() },
          create: { memberId: input.userId },
          select: { id: true },
        });
        await tx.supportMessage.create({
          data: {
            threadId: thread.id,
            senderId: input.senderId,
            text: input.message,
          },
        });
      }
      await tx.dueReminder.create({
        data: {
          partnerId: input.partnerId,
          amount: input.due,
          message: input.message,
          sentById: input.sentById,
          isAutomatic: input.sentById === null,
        },
      });
    });
    // Live, if their app is open: the app shows it with a Pay Now.
    this.events.publishToUser(input.userId, 'dueReminder', {
      dueAmount: input.due,
      message: input.message,
    });
  }

  /** Automatic reminders are written in Support as the first admin (partners only ever see "Support"). */
  private async systemSenderId(): Promise<string | null> {
    const admin = await this.prisma.user.findFirst({
      where: { role: UserRole.ADMIN },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    return admin?.id ?? null;
  }
}
