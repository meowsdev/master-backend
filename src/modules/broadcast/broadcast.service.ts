import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import type { UserEventPublisher } from '../order-dispatch/user-events';
import { NotificationsService } from '../notifications/notifications.service';
import { BroadcastAudienceDto, CreateBroadcastDto } from './dto/broadcast.dto';

const MEMBER_ROLES: UserRole[] = [
  UserRole.CLIENT,
  UserRole.PARTNER,
  UserRole.SPECIALIST,
];
/** The office accounts (owner, 2026-12-10: notices can go to staff too). */
const STAFF_ROLES: UserRole[] = [
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.SUPPORT,
  UserRole.HR,
  UserRole.COUNSELOR,
];

/** Which roles one audience means. */
function rolesOf(
  audienceRole: BroadcastAudienceDto['audienceRole'],
): UserRole[] {
  if (audienceRole === 'ALL') return MEMBER_ROLES;
  if (audienceRole === 'STAFF') return STAFF_ROLES;
  if (audienceRole === 'EVERYONE') return [...MEMBER_ROLES, ...STAFF_ROLES];
  return [audienceRole];
}
/** Messages written per database transaction while sending. */
const SEND_BATCH = 50;
/** A broadcast stuck in SENDING longer than this (the server restarted mid-send) is picked up again. */
const STUCK_SENDING_MS = 15 * 60 * 1000;
/** There is no SMS gateway yet: SMS is recorded as waiting for one. */
export const SMS_NO_GATEWAY = 'NO_GATEWAY';

export interface BroadcastRecipient {
  id: string;
  name: string | null;
  role: UserRole;
  mobileNumber: string;
  profilePhoto: string | null;
  isVerified: boolean;
  completedOrders: number;
}

const shortPreview = (text: string) =>
  text.length > 120 ? `${text.slice(0, 117)}...` : text;

/**
 * Admin broadcasts: one offer or notice to many clients, partners and/or specialists. In the app it is written into
 * each person's Support chat (the same thread as due reminders), so it stays there with an unread badge and a live
 * `supportNotification`. SMS has no gateway yet, so an SMS broadcast is kept with smsStatus NO_GATEWAY.
 * Verified = KYC approved for a partner, a verified phone for a client or specialist. Banned people never get one.
 */
@Injectable()
export class BroadcastService {
  private readonly logger = new Logger(BroadcastService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    @Optional()
    @Inject(USER_EVENT_PUBLISHER)
    private readonly events?: UserEventPublisher,
  ) {}

  /** People an admin can pick from: most completed orders first. */
  async candidates(
    audience: Pick<BroadcastAudienceDto, 'audienceRole' | 'verification'>,
    search?: string,
  ) {
    const people = await this.findPeople(
      {
        audienceRole: audience.audienceRole,
        verification: audience.verification,
      },
      search,
    );
    return this.withCompletedOrders(people);
  }

  /** How many will get it, how many of each kind, and the first few names. */
  async preview(audience: BroadcastAudienceDto) {
    const recipients = await this.resolveRecipients(audience);
    return {
      count: recipients.length,
      byRole: {
        CLIENT: recipients.filter(
          (person) => person.role === UserRole.CLIENT,
        ).length,
        PARTNER: recipients.filter(
          (person) => person.role === UserRole.PARTNER,
        ).length,
        SPECIALIST: recipients.filter(
          (person) => person.role === UserRole.SPECIALIST,
        ).length,
      },
      sample: recipients.slice(0, 12),
    };
  }

  list() {
    return this.prisma.broadcast.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { createdBy: { select: { id: true, name: true } } },
    });
  }

  async create(adminId: string, dto: CreateBroadcastDto) {
    const message = dto.message.trim();
    if (!message) throw new BadRequestException('Write a message.');
    const channel = dto.channel ?? 'MESSAGE';
    const title = dto.title?.trim() || null;
    if (channel === 'NOTIFICATION' && !title)
      throw new BadRequestException('Write the notification title.');
    const viaApp = dto.viaApp ?? true;
    // A notification lives in the app only; SMS stays with the Support-chat message.
    const viaSms = channel === 'NOTIFICATION' ? false : (dto.viaSms ?? false);
    if (!viaApp && !viaSms)
      throw new BadRequestException('Choose how it goes out: app or SMS.');
    const pickMode = dto.pickMode ?? 'ALL';
    if (pickMode === 'TOP' && !dto.topN)
      throw new BadRequestException('Write how many people it goes to.');
    if (pickMode === 'SELECTED' && !dto.includeIds?.length)
      throw new BadRequestException('Choose at least one person.');

    const now = new Date();
    const scheduledAt = dto.scheduledAt ? new Date(dto.scheduledAt) : now;
    if (Number.isNaN(scheduledAt.getTime()))
      throw new BadRequestException('That time is not valid.');
    // A minute of slack: "now" from a slow phone is not "in the past".
    if (scheduledAt.getTime() < now.getTime() - 60_000)
      throw new BadRequestException('It cannot be scheduled in the past.');

    const recipients = await this.resolveRecipients(dto);
    if (recipients.length === 0)
      throw new BadRequestException('Nobody matches this selection.');

    const broadcast = await this.prisma.broadcast.create({
      data: {
        createdById: adminId,
        channel,
        title,
        message,
        audienceRole: dto.audienceRole,
        verification: dto.verification ?? 'ALL',
        pickMode,
        topN: pickMode === 'TOP' ? dto.topN : null,
        includeIds: pickMode === 'SELECTED' ? dto.includeIds : [],
        excludeIds: dto.excludeIds ?? [],
        viaApp,
        viaSms,
        scheduledAt,
        recipientCount: recipients.length,
      },
    });

    // Due now: send it in the background, the admin does not wait for hundreds of messages.
    if (scheduledAt.getTime() <= now.getTime() + 30_000)
      void this.claimAndSend(broadcast.id);
    return broadcast;
  }

  async cancel(id: string) {
    const { count } = await this.prisma.broadcast.updateMany({
      where: { id, status: 'SCHEDULED' },
      data: { status: 'CANCELLED' },
    });
    if (count === 0) {
      const exists = await this.prisma.broadcast.findUnique({
        where: { id },
        select: { id: true },
      });
      if (!exists) throw new NotFoundException('Broadcast not found');
      throw new BadRequestException(
        'This can no longer be cancelled: sending has already started.',
      );
    }
    return this.prisma.broadcast.findUnique({ where: { id } });
  }

  /** The scheduler: every broadcast whose time has come (and any left half-sent by a restart). */
  async sendDue(): Promise<number> {
    const now = new Date();
    const due = await this.prisma.broadcast.findMany({
      where: {
        OR: [
          { status: 'SCHEDULED', scheduledAt: { lte: now } },
          {
            status: 'SENDING',
            updatedAt: { lt: new Date(now.getTime() - STUCK_SENDING_MS) },
          },
        ],
      },
      orderBy: { scheduledAt: 'asc' },
      select: { id: true },
    });
    let sent = 0;
    for (const { id } of due) if (await this.claimAndSend(id)) sent += 1;
    return sent;
  }

  /**
   * Takes the broadcast (only one server instance and one run can), then writes it to everyone it is for now.
   * People who already got it (a restart mid-send) are skipped, so nobody gets it twice.
   */
  private async claimAndSend(id: string): Promise<boolean> {
    try {
      const stuckBefore = new Date(Date.now() - STUCK_SENDING_MS);
      const { count } = await this.prisma.broadcast.updateMany({
        where: {
          id,
          OR: [
            { status: 'SCHEDULED' },
            { status: 'SENDING', updatedAt: { lt: stuckBefore } },
          ],
        },
        data: { status: 'SENDING' },
      });
      if (count === 0) return false;
      const broadcast = await this.prisma.broadcast.findUniqueOrThrow({
        where: { id },
      });
      const recipients = await this.resolveRecipients({
        audienceRole:
          broadcast.audienceRole as BroadcastAudienceDto['audienceRole'],
        verification:
          broadcast.verification as BroadcastAudienceDto['verification'],
        pickMode: broadcast.pickMode as BroadcastAudienceDto['pickMode'],
        topN: broadcast.topN ?? undefined,
        includeIds: broadcast.includeIds,
        excludeIds: broadcast.excludeIds,
      });

      let appSent = broadcast.appSent;
      if (broadcast.viaApp && broadcast.channel === 'NOTIFICATION') {
        // The bell: one notification each, kept with its own read mark. People who already got this one (a restart
        // mid-send) are skipped, so nobody gets it twice.
        const title = broadcast.title ?? shortPreview(broadcast.message);
        const already = new Set(
          (
            await this.prisma.notification.findMany({
              where: {
                title,
                userId: { in: recipients.map((person) => person.id) },
                createdAt: { gte: broadcast.createdAt },
              },
              select: { userId: true },
            })
          ).map((row) => row.userId),
        );
        for (const person of recipients) {
          if (already.has(person.id)) continue;
          const written = await this.notifications.notify({
            userId: person.id,
            type: 'INFO',
            title,
            body: broadcast.message,
          });
          if (written) appSent += 1;
        }
        await this.prisma.broadcast.update({
          where: { id },
          data: { appSent },
        });
      } else if (broadcast.viaApp) {
        // Already written to (a restart mid-send): the same text from the same sender since it was created.
        const already = new Set(
          (
            await this.prisma.supportMessage.findMany({
              where: {
                senderId: broadcast.createdById,
                text: broadcast.message,
                createdAt: { gte: broadcast.createdAt },
              },
              select: { thread: { select: { memberId: true } } },
            })
          ).map((row) => row.thread.memberId),
        );
        const pending = recipients.filter((person) => !already.has(person.id));
        for (let start = 0; start < pending.length; start += SEND_BATCH) {
          const batch = pending.slice(start, start + SEND_BATCH);
          const written = await this.prisma.$transaction(async (tx) => {
            const rows: {
              memberId: string;
              threadId: string;
              messageId: string;
              createdAt: Date;
            }[] = [];
            for (const person of batch) {
              const thread = await tx.supportThread.upsert({
                where: { memberId: person.id },
                update: { updatedAt: new Date() },
                create: { memberId: person.id },
                select: { id: true },
              });
              const created = await tx.supportMessage.create({
                data: {
                  threadId: thread.id,
                  senderId: broadcast.createdById,
                  text: broadcast.message,
                },
                select: { id: true, createdAt: true },
              });
              rows.push({
                memberId: person.id,
                threadId: thread.id,
                messageId: created.id,
                createdAt: created.createdAt,
              });
            }
            return rows;
          });
          appSent += written.length;
          await this.prisma.broadcast.update({
            where: { id },
            data: { appSent },
          });
          for (const row of written)
            this.alert(row.memberId, {
              threadId: row.threadId,
              messageId: row.messageId,
              fromSupport: true,
              preview: shortPreview(broadcast.message),
              createdAt: row.createdAt,
            });
        }
      }

      await this.prisma.broadcast.update({
        where: { id },
        data: {
          status: 'SENT',
          sentAt: new Date(),
          recipientCount: recipients.length,
          appSent,
          smsStatus: broadcast.viaSms ? SMS_NO_GATEWAY : 'NONE',
          error: null,
        },
      });
      return true;
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.logger.error(`Broadcast ${id} failed: ${text}`);
      await this.prisma.broadcast
        .update({
          where: { id },
          data: { status: 'FAILED', error: text.slice(0, 500) },
        })
        .catch(() => undefined);
      return false;
    }
  }

  private alert(userId: string, payload: unknown) {
    try {
      this.events?.publishToUser(userId, 'supportNotification', payload);
    } catch (error) {
      this.logger.warn(
        `Broadcast alert not sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Everyone this audience means, in the order they would be picked (most completed orders first for TOP). */
  async resolveRecipients(
    audience: BroadcastAudienceDto,
  ): Promise<BroadcastRecipient[]> {
    const pickMode = audience.pickMode ?? 'ALL';
    const people = await this.findPeople(audience);
    const exclude = new Set(audience.excludeIds ?? []);
    let chosen = people.filter((person) => !exclude.has(person.id));
    if (pickMode === 'SELECTED') {
      const include = new Set(audience.includeIds ?? []);
      chosen = chosen.filter((person) => include.has(person.id));
    }
    const counted = await this.withCompletedOrders(chosen);
    return pickMode === 'TOP'
      ? counted.slice(0, Math.max(0, audience.topN ?? 0))
      : counted;
  }

  private findPeople(
    audience: Pick<BroadcastAudienceDto, 'audienceRole' | 'verification'>,
    search?: string,
  ) {
    const roles = rolesOf(audience.audienceRole);
    const verified: Prisma.UserWhereInput = {
      OR: [
        {
          role: UserRole.PARTNER,
          partnerProfile: { kyc: { status: 'APPROVED' } },
        },
        {
          role: {
            in: [UserRole.CLIENT, UserRole.SPECIALIST, ...STAFF_ROLES],
          },
          isVerified: true,
        },
      ],
    };
    const and: Prisma.UserWhereInput[] = [
      { role: { in: roles } },
      { status: { not: 'BANNED' } },
    ];
    if (audience.verification === 'VERIFIED') and.push(verified);
    if (audience.verification === 'UNVERIFIED') and.push({ NOT: verified });
    const query = search?.trim();
    if (query)
      and.push({
        OR: [
          { name: { contains: query, mode: 'insensitive' } },
          { mobileNumber: { contains: query } },
          {
            partnerProfile: {
              companyName: { contains: query, mode: 'insensitive' },
            },
          },
        ],
      });
    return this.prisma.user.findMany({
      where: { AND: and },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        role: true,
        mobileNumber: true,
        profilePhoto: true,
        isVerified: true,
        clientProfile: { select: { id: true } },
        partnerProfile: {
          select: {
            id: true,
            companyName: true,
            kyc: { select: { status: true } },
          },
        },
        specialistProfile: { select: { id: true } },
      },
    });
  }

  /** Adds each person's completed orders (as client, partner or specialist) and sorts by it, most first. */
  private async withCompletedOrders(
    people: Awaited<ReturnType<BroadcastService['findPeople']>>,
  ): Promise<BroadcastRecipient[]> {
    if (people.length === 0) return [];
    const done = { orderStatus: 'COMPLETED' } as const;
    const [byClient, byPartner, bySpecialist] = await Promise.all([
      this.prisma.order.groupBy({
        by: ['clientId'],
        where: done,
        _count: { _all: true },
      }),
      this.prisma.order.groupBy({
        by: ['partnerId'],
        where: done,
        _count: { _all: true },
      }),
      this.prisma.order.groupBy({
        by: ['specialistId'],
        where: { ...done, specialistId: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const clients = new Map(
      byClient.map((row) => [row.clientId, row._count._all]),
    );
    const partners = new Map(
      byPartner.map((row) => [row.partnerId, row._count._all]),
    );
    const specialists = new Map(
      bySpecialist.map((row) => [row.specialistId, row._count._all]),
    );
    const countFor = (person: (typeof people)[number]) => {
      if (person.role === UserRole.PARTNER)
        return person.partnerProfile
          ? (partners.get(person.partnerProfile.id) ?? 0)
          : 0;
      if (person.role === UserRole.SPECIALIST)
        return person.specialistProfile
          ? (specialists.get(person.specialistProfile.id) ?? 0)
          : 0;
      return person.clientProfile
        ? (clients.get(person.clientProfile.id) ?? 0)
        : 0;
    };
    return people
      .map((person) => ({
        id: person.id,
        name: person.partnerProfile?.companyName || person.name,
        role: person.role,
        mobileNumber: person.mobileNumber,
        profilePhoto: person.profilePhoto,
        isVerified:
          person.role === UserRole.PARTNER
            ? person.partnerProfile?.kyc?.status === 'APPROVED'
            : person.isVerified,
        completedOrders: countFor(person),
      }))
      .sort((a, b) => b.completedOrders - a.completedOrders);
  }
}
