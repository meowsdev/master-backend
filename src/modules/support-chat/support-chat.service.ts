import { callLogPreview, parseCallLog } from '../calls/call-log';
import { counselorMay } from '../auth/counselor-permissions';
import { isLoggedIn, liveSessionCountSelect } from '../auth/session-presence';
import { USER_PRESENCE } from '../chat/user-presence';
import type { PushNotification, PushSender } from '../push/push-sender';
import { PUSH_SENDER } from '../push/push-sender';
import type { UserPresence } from '../chat/user-presence';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { KycStatus, Prisma, ServiceKind, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { assertNoPhoneNumber } from '../../common/contact-privacy';
import { USER_EVENT_PUBLISHER } from '../order-dispatch/user-events';
import type { UserEventPublisher } from '../order-dispatch/user-events';
import { isVoiceMessageUrl } from '../uploads/voice-message';
import { isChatImageUrl } from '../uploads/chat-image';
import { isChatDocumentUrl } from '../uploads/chat-document';
import type { SupportMessageType } from './dto/support-chat.dto';

/** Platform staff who answer on the support side of every thread. */
const STAFF_ROLES: UserRole[] = [
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.SUPPORT,
];
/** The same list, for the support calls (modules/calls), so both always ring / answer the same people. */
export const SUPPORT_STAFF_ROLES: readonly UserRole[] = STAFF_ROLES;
/** The people staff can write to. */
const MEMBER_ROLES: UserRole[] = [
  UserRole.PARTNER,
  UserRole.SPECIALIST,
  UserRole.CLIENT,
];

/** The admin has one list per kind of person. */
const ROLES_BY_DIRECTORY: Record<
  'PARTNER' | 'SPECIALIST' | 'CLIENT',
  UserRole[]
> = {
  PARTNER: [UserRole.PARTNER],
  SPECIALIST: [UserRole.SPECIALIST],
  CLIENT: [UserRole.CLIENT],
};

/**
 * Which list a person belongs in is decided by the sides they own, not by the side they happen to be sitting on
 * (owner, 2026-12-29).
 *
 * `User.role` says which side Switch Account last put them on, so listing by it alone made a member jump from one
 * tab to another the moment they switched -- a partner looking at their client side vanished from the partners
 * list, and staff could not tell who was really what. The profile rows do not move: one number with a client side
 * and an approved partner side belongs in both lists, as it always did in the office's head.
 *
 * `role` is still accepted beside the profile, so nobody is lost who has a side but no profile row yet (an older
 * account, or one made before that side wrote its row).
 */
const DIRECTORY_SIDE: Record<
  'PARTNER' | 'SPECIALIST' | 'CLIENT',
  Prisma.UserWhereInput
> = {
  // A partner side counts once their verification is approved; a sent-but-unapproved one is added separately below.
  PARTNER: { partnerProfile: { kyc: { status: KycStatus.APPROVED } } },
  SPECIALIST: { specialistProfile: { isNot: null } },
  CLIENT: { clientProfile: { isNot: null } },
};

/** A verification sent and waiting for an admin (a saved but unsent form has no submittedAt). */
const KYC_REQUEST = { status: KycStatus.PENDING, submittedAt: { not: null } };

/**
 * Where a partner's verification stands, for the partners list: APPROVED, REQUEST (sent, waiting for an admin),
 * REJECTED, or NOT_SENT (never sent).
 */
export type DirectoryKycStatus =
  'APPROVED' | 'REQUEST' | 'REJECTED' | 'NOT_SENT';
const directoryKycStatus = (
  kyc: { status: KycStatus; submittedAt: Date | null } | null | undefined,
): DirectoryKycStatus => {
  if (kyc?.status === KycStatus.APPROVED) return 'APPROVED';
  if (kyc?.status === KycStatus.REJECTED) return 'REJECTED';
  return kyc?.submittedAt ? 'REQUEST' : 'NOT_SENT';
};

const shortPreview = (text: string) =>
  text.length > 120 ? `${text.slice(0, 117)}...` : text;

/** What an alert or a list shows for a message: its words, or what kind of file it is. */
export const supportMessagePreview = (message: {
  text: string;
  type?: string | null;
}) => {
  if (message.type === 'AUDIO') return '🎤 Voice message';
  if (message.type === 'CALL') {
    const log = parseCallLog(message.text);
    return log ? callLogPreview(log, log.outcome === 'COMPLETED') : '📞 Call';
  }
  if (message.type === 'IMAGE')
    return message.text ? `📷 ${message.text}` : '📷 Photo';
  if (message.type === 'FILE') return `📄 ${message.text || 'Document'}`;
  return message.text;
};

/** Each file kind only from our own upload folder, so a message never points anywhere else. */
const FILE_CHECK: Record<
  Exclude<SupportMessageType, 'TEXT'>,
  (url: string) => boolean
> = {
  AUDIO: isVoiceMessageUrl,
  IMAGE: isChatImageUrl,
  FILE: isChatDocumentUrl,
};

export const isSupportStaff = (role: string) =>
  STAFF_ROLES.includes(role as UserRole) ||
  counselorMay(role, 'canChatWithMembers');

/** Everyone who answers Support now: the support roles, plus counselors while the admin allows them member chats. */
export const supportStaffRoles = (): UserRole[] =>
  counselorMay(UserRole.COUNSELOR, 'canChatWithMembers')
    ? [...STAFF_ROLES, UserRole.COUNSELOR]
    : [...STAFF_ROLES];
/** The support lock lapses this long after the handler's last action (opened, typed, sent). */
export const SUPPORT_LOCK_IDLE_MS = 5 * 60_000;

/** Who may take a thread from the staff member handling it. */
const canTakeOverSupport = (role: string) =>
  role === UserRole.ADMIN || role === UserRole.MANAGER;

/** The socket event every support staff member hears when a thread's handler changes. */
export const SUPPORT_LOCK_EVENT = 'supportThreadLock';

export type SupportHandler = { id: string; name: string | null } | null;

/** The handler, if their lock has not lapsed. */
const liveHandlerId = (
  thread: { handlerId: string | null; handlerSeenAt: Date | null },
  now = Date.now(),
) =>
  thread.handlerId &&
  thread.handlerSeenAt &&
  now - thread.handlerSeenAt.getTime() < SUPPORT_LOCK_IDLE_MS
    ? thread.handlerId
    : null;

const isSupportMember = (role: string) =>
  MEMBER_ROLES.includes(role as UserRole);

interface Viewer {
  id: string;
  role: string;
}

/** The live alert of a new support message (socket `supportNotification`), sent to the side that did not write it. */
export interface SupportNotification {
  threadId: string;
  messageId: string;
  /** true: staff wrote to the member. false: the member wrote to staff. */
  fromSupport: boolean;
  /** Staff only: who wrote, and which list (rail tab) they are in. Members only ever see "Support". */
  memberId?: string;
  memberName?: string | null;
  memberRole?: string;
  preview: string;
  createdAt: Date;
}

/** Unread member messages for staff, per list (rail tab). */
export interface SupportUnreadSummary {
  PARTNER: number;
  SPECIALIST: number;
  CLIENT: number;
  total: number;
}

@Injectable()
export class SupportChatService {
  private readonly logger = new Logger(SupportChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(USER_EVENT_PUBLISHER)
    private readonly events?: UserEventPublisher,
    @Optional()
    @Inject(USER_PRESENCE)
    private readonly presence?: UserPresence,
    @Optional()
    @Inject(PUSH_SENDER)
    private readonly push?: PushSender,
  ) {}

  /** Staff list of every partner or client, each with the latest message and how many they have not read. */
  async listDirectory(
    viewer: Viewer,
    role: 'PARTNER' | 'SPECIALIST' | 'CLIENT',
    search?: string,
  ) {
    this.assertStaff(viewer);
    const term = search?.trim();

    const isPartners = role === 'PARTNER';
    const members = await this.prisma.user.findMany({
      where: {
        // Both conditions must hold. (They used to be two `OR` keys in one object, so a search replaced the partners
        // list's own condition and found clients too.)
        AND: [
          // The partners list also has everyone who sent a verification to become a partner but is not one yet: a
          // client, and a specialist who is switching over (owner, 2026-12-17: a specialist's request was counted by
          // the chip but never listed, so nobody could approve it). They keep their own role until they switch.
          isPartners
            ? {
                OR: [
                  { role: { in: ROLES_BY_DIRECTORY[role] } },
                  DIRECTORY_SIDE[role],
                  // Everyone who sent a verification to become a partner but is not one yet, whichever side they
                  // are on, so an admin can find the request and approve it (owner, 2026-12-17).
                  { partnerProfile: { kyc: KYC_REQUEST } },
                ],
              }
            : {
                OR: [
                  { role: { in: ROLES_BY_DIRECTORY[role] } },
                  DIRECTORY_SIDE[role],
                ],
              },
          ...(term
            ? [
                {
                  OR: [
                    { name: { contains: term, mode: 'insensitive' as const } },
                    {
                      username: {
                        contains: term,
                        mode: 'insensitive' as const,
                      },
                    },
                    { mobileNumber: { contains: term } },
                  ],
                },
              ]
            : []),
        ],
      },
      select: {
        id: true,
        name: true,
        username: true,
        mobileNumber: true,
        profilePhoto: true,
        role: true,
        status: true,
        isRestricted: true,
        // The verification tick beside the name: black for OTP, blue when the paid verification is on too.
        isVerified: true,
        isPayVerified: true,
        // Live sessions, read back as `isLoggedIn`: staff see a faded tick on anyone who has left the app, so they
        // know to send an SMS rather than a message (owner, 2026-12-19).
        ...liveSessionCountSelect(),
        // Where they are, for the staff location filter: a client's / specialist's own district and upazila,
        // a partner's work areas.
        districtId: true,
        upazilaId: true,
        partnerProfile: {
          select: {
            kyc: { select: { status: true, submittedAt: true } },
            isCompanyEmployee: true,
            // Home & Field or Digital, so staff can tell the two apart and filter the list (owner, 2026-12-29).
            kind: true,
            // Staff see each partner's money in the list (owner, 2026-12-17); a negative wallet is their due.
            ...(isPartners
              ? {
                  walletBalance: true,
                  serviceAreas: {
                    select: { districtId: true, upazilaId: true },
                  },
                }
              : {}),
          },
        },
        supportThread: {
          select: {
            id: true,
            lastStaffReadAt: true,
            handlerId: true,
            handlerSeenAt: true,
            messages: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { text: true, type: true, createdAt: true },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });

    const handlerIds = [
      ...new Set(
        members
          .map((m) => (m.supportThread ? liveHandlerId(m.supportThread) : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const handlerNames = new Map(
      handlerIds.length
        ? (
            await this.prisma.user.findMany({
              where: { id: { in: handlerIds } },
              select: { id: true, name: true },
            })
          ).map((u) => [u.id, u.name])
        : [],
    );

    /*
     * A specialist has no kind of their own: what they do says it (owner, 2026-12-29). The kinds of the categories
     * their ticked services sit under, read in one query for the whole list, so staff can filter the digital ones
     * out. A specialist who does both is in both.
     */
    const kindsByUser = new Map<string, ServiceKind[]>();
    if (role === 'SPECIALIST') {
      const skills = await this.prisma.serviceAssignee.findMany({
        where: { userId: { in: members.map((m) => m.id) }, isActive: true },
        select: {
          userId: true,
          service: {
            select: {
              category: {
                select: { kind: true, group: { select: { kind: true } } },
              },
            },
          },
        },
      });
      for (const skill of skills) {
        // The category this service sits under says which tab it belongs to; its own kind if it sits at the top.
        const kind =
          skill.service.category.group?.kind ?? skill.service.category.kind;
        const kinds = kindsByUser.get(skill.userId) ?? [];
        if (!kinds.includes(kind))
          kindsByUser.set(skill.userId, [...kinds, kind]);
      }
    }

    // One look at the open sockets for the whole list, not one per row.
    const online =
      this.presence?.onlineUserIds(members.map((m) => m.id)) ??
      new Set<string>();

    const rows = await Promise.all(
      members.map(
        async ({ supportThread, partnerProfile, _count, ...member }) => {
          const handlerId = supportThread ? liveHandlerId(supportThread) : null;
          const lastMessage = supportThread?.messages[0] ?? null;
          const unreadCount = supportThread
            ? await this.prisma.supportMessage.count({
                where: {
                  threadId: supportThread.id,
                  senderId: member.id,
                  ...(supportThread.lastStaffReadAt
                    ? { createdAt: { gt: supportThread.lastStaffReadAt } }
                    : {}),
                },
              })
            : 0;
          return {
            ...member,
            isLoggedIn: isLoggedIn({ _count }),
            isOnline: online.has(member.id),
            // Partners only: their verification, so the list can show requests and unverified partners.
            ...(isPartners
              ? {
                  kycStatus: directoryKycStatus(partnerProfile?.kyc),
                  kycSubmittedAt: partnerProfile?.kyc?.submittedAt ?? null,
                  // Staff see a "Permanent" tag on company employees (owner, 2026-12-09); clients never get this list.
                  isCompanyEmployee: partnerProfile?.isCompanyEmployee ?? false,
                  // Which kind of partner: the laptop or the hammer beside their name, and the kind chips.
                  kind: partnerProfile?.kind ?? null,
                  // Their wallet: below zero is what they owe the platform. Only staff ever get this list.
                  walletBalance: Number(
                    (partnerProfile as { walletBalance?: unknown } | null)
                      ?.walletBalance ?? 0,
                  ),
                  serviceAreas:
                    (
                      partnerProfile as {
                        serviceAreas?: {
                          districtId: number;
                          upazilaId: number;
                        }[];
                      } | null
                    )?.serviceAreas ?? [],
                }
              : {}),
            // Specialists: the kinds of work they ticked (empty while they have ticked nothing).
            ...(role === 'SPECIALIST'
              ? { kinds: kindsByUser.get(member.id) ?? [] }
              : {}),
            threadId: supportThread?.id ?? null,
            lastMessage,
            unreadCount,
            /** The staff member handling this thread now (support lock), or null. */
            handler: handlerId
              ? { id: handlerId, name: handlerNames.get(handlerId) ?? null }
              : null,
          };
        },
      ),
    );

    // People you already talk to come first, newest conversation on top.
    return rows.sort((a, b) => {
      if (a.lastMessage && b.lastMessage)
        return (
          b.lastMessage.createdAt.getTime() - a.lastMessage.createdAt.getTime()
        );
      if (a.lastMessage) return -1;
      if (b.lastMessage) return 1;
      return 0;
    });
  }

  /** Staff open (or start) the thread with one partner or client. */
  async openThreadForStaff(viewer: Viewer, memberId: string) {
    this.assertStaff(viewer);
    const member = await this.prisma.user.findUnique({
      where: { id: memberId },
      select: {
        id: true,
        name: true,
        username: true,
        mobileNumber: true,
        profilePhoto: true,
        role: true,
      },
    });
    if (!member || !isSupportMember(member.role))
      throw new NotFoundException('Partner, specialist or client not found');
    const thread = await this.getOrCreateThread(member.id);
    return { threadId: thread.id, member };
  }

  /** A partner or client's own thread; null until someone has written. */
  async getMine(viewer: Viewer) {
    this.assertMember(viewer);
    const thread = await this.prisma.supportThread.findUnique({
      where: { memberId: viewer.id },
      select: {
        id: true,
        lastMemberReadAt: true,
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { text: true, type: true, createdAt: true },
        },
      },
    });
    if (!thread) return { threadId: null, unreadCount: 0, lastMessage: null };

    const unreadCount = await this.prisma.supportMessage.count({
      where: {
        threadId: thread.id,
        senderId: { not: viewer.id },
        ...(thread.lastMemberReadAt
          ? { createdAt: { gt: thread.lastMemberReadAt } }
          : {}),
      },
    });
    return {
      threadId: thread.id,
      unreadCount,
      lastMessage: thread.messages[0] ?? null,
    };
  }

  /** Members start their own thread the first time they open "Support". */
  async openOwnThread(viewer: Viewer) {
    this.assertMember(viewer);
    const thread = await this.getOrCreateThread(viewer.id);
    return { threadId: thread.id };
  }

  /**
   * Oldest first. With `limit` (the web's scrolling): the newest `limit` messages, or those just older than `before`.
   * Without it, as it always was (the first 500), for clients that do not page.
   */
  async getMessages(
    viewer: Viewer,
    threadId: string,
    page: { limit?: number; before?: string } = {},
  ) {
    const thread = await this.loadAuthorizedThread(viewer, threadId);
    const select = {
      id: true,
      text: true,
      type: true,
      fileUrl: true,
      createdAt: true,
      senderId: true,
    } as const;
    let messages;
    if (page.limit) {
      const cursor = page.before
        ? await this.prisma.supportMessage.findFirst({
            where: { id: page.before, threadId },
            select: { id: true, createdAt: true },
          })
        : null;
      if (page.before && !cursor) return [];
      const newestFirst = await this.prisma.supportMessage.findMany({
        where: {
          threadId,
          ...(cursor
            ? {
                OR: [
                  { createdAt: { lt: cursor.createdAt } },
                  { createdAt: cursor.createdAt, id: { lt: cursor.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: page.limit,
        select,
      });
      messages = newestFirst.reverse();
    } else {
      messages = await this.prisma.supportMessage.findMany({
        where: { threadId },
        orderBy: { createdAt: 'asc' },
        take: 500,
        select,
      });
    }
    // Members only learn "this is from Support", never which staff member wrote it.
    return messages.map(({ senderId, ...message }) => ({
      ...message,
      fromSupport: senderId !== thread.memberId,
    }));
  }

  /**
   * A text message (a plain string, or { text }), or a voice message / photo / PDF already uploaded through /uploads
   * ({ type, fileUrl }, with a caption or the PDF's name as text).
   */
  async sendMessage(
    viewer: Viewer,
    threadId: string,
    input:
      string | { text?: string; type?: SupportMessageType; fileUrl?: string },
  ) {
    const thread = await this.loadAuthorizedThread(viewer, threadId);
    const {
      text = '',
      type = 'TEXT',
      fileUrl,
    } = typeof input === 'string' ? { text: input } : input;
    const trimmed = text.trim();
    if (type === 'TEXT') {
      if (!trimmed) throw new BadRequestException('Message is empty');
    } else if (!fileUrl || !FILE_CHECK[type](fileUrl)) {
      throw new BadRequestException('Upload the file first, then send it');
    }
    // Partners and clients keep the conversation in the app, like everywhere else.
    if (trimmed && !isSupportStaff(viewer.role)) assertNoPhoneNumber(trimmed);
    // Staff write only while the thread is theirs (support lock); a free thread becomes theirs now.
    if (isSupportStaff(viewer.role) && viewer.id !== thread.memberId) {
      const lock = await this.claimLock(viewer, threadId);
      if (!lock.isMine)
        throw new ConflictException(
          `${lock.handler?.name ?? 'Another staff member'} is handling this conversation`,
        );
    }

    const message = await this.prisma.supportMessage.create({
      data: {
        threadId,
        senderId: viewer.id,
        text: type === 'AUDIO' ? '' : trimmed,
        type,
        fileUrl: type === 'TEXT' ? null : fileUrl,
      },
      select: {
        id: true,
        text: true,
        type: true,
        fileUrl: true,
        createdAt: true,
      },
    });
    await this.prisma.supportThread.update({
      where: { id: threadId },
      data: { updatedAt: new Date() },
    });
    const fromSupport = viewer.id !== thread.memberId;
    void this.notify(thread, {
      threadId,
      messageId: message.id,
      fromSupport,
      preview: shortPreview(supportMessagePreview(message)),
      createdAt: message.createdAt,
    });
    return { ...message, fromSupport };
  }

  /**
   * A call's history line (calls/call-log.ts), saved by the call system after a support call, as a 'CALL' message
   * from the caller. Answered: both sides were in it, so the thread counts as read for both. Missed: the other side
   * gets the usual support alert with `preview`, and it stays unread for them.
   */
  async recordCallLog(
    threadId: string,
    callerId: string,
    text: string,
    input: { answered: boolean; preview: string },
  ) {
    const thread = await this.prisma.supportThread.findUnique({
      where: { id: threadId },
      select: { id: true, memberId: true },
    });
    if (!thread) return;
    const message = await this.prisma.supportMessage.create({
      data: { threadId, senderId: callerId, text, type: 'CALL', fileUrl: null },
      select: { id: true, createdAt: true },
    });
    const now = new Date();
    await this.prisma.supportThread.update({
      where: { id: threadId },
      data: input.answered
        ? { updatedAt: now, lastStaffReadAt: now, lastMemberReadAt: now }
        : { updatedAt: now },
    });
    const fromSupport = callerId !== thread.memberId;
    if (!input.answered) {
      void this.notify(thread, {
        threadId,
        messageId: message.id,
        fromSupport,
        preview: shortPreview(input.preview),
        createdAt: message.createdAt,
      });
    } else {
      // Other staff: their list shows the new last line.
      void this.publishToStaff('supportUpdated', {
        threadId,
        memberId: thread.memberId,
      }).catch(() => undefined);
    }
  }

  /*
   * Support lock (owner, 2026-12-07): the staff member who opens a thread handles it; other staff read it but cannot
   * write or call until they leave or 5 minutes pass without an action from them. Admin and manager may take it over.
   * claimLock is also the handler's "still here" (open, typing, send): it moves their 5 minutes on.
   */
  async claimLock(
    viewer: Viewer,
    threadId: string,
    takeOver = false,
  ): Promise<{ handler: SupportHandler; isMine: boolean }> {
    this.assertStaff(viewer);
    const now = new Date();
    const lapsed = new Date(now.getTime() - SUPPORT_LOCK_IDLE_MS);
    const before = await this.prisma.supportThread.findUnique({
      where: { id: threadId },
      select: { handlerId: true, handlerSeenAt: true },
    });
    if (!before) throw new NotFoundException('Conversation not found');
    const mayTake = takeOver && canTakeOverSupport(viewer.role);
    // One statement, so two staff opening the same thread at once cannot both get it.
    const taken = await this.prisma.supportThread.updateMany({
      where: {
        id: threadId,
        ...(mayTake
          ? {}
          : {
              OR: [
                { handlerId: null },
                { handlerId: viewer.id },
                { handlerSeenAt: null },
                { handlerSeenAt: { lt: lapsed } },
              ],
            }),
      },
      data: { handlerId: viewer.id, handlerSeenAt: now },
    });
    if (taken.count === 1) {
      const me = { id: viewer.id, name: await this.nameOf(viewer.id) };
      if (liveHandlerId(before, now.getTime()) !== viewer.id)
        void this.publishToStaff(SUPPORT_LOCK_EVENT, { threadId, handler: me });
      return { handler: me, isMine: true };
    }
    return { ...(await this.getLock(viewer, threadId)), isMine: false };
  }

  /** Who handles the thread now (null: free). */
  async getLock(
    viewer: Viewer,
    threadId: string,
  ): Promise<{ handler: SupportHandler; isMine: boolean }> {
    this.assertStaff(viewer);
    const handlerId = await this.activeHandlerId(threadId);
    return {
      handler: handlerId
        ? { id: handlerId, name: await this.nameOf(handlerId) }
        : null,
      isMine: handlerId === viewer.id,
    };
  }

  /** The handler leaves the thread: it is free for the others at once. */
  async releaseLock(viewer: Viewer, threadId: string) {
    this.assertStaff(viewer);
    const released = await this.prisma.supportThread.updateMany({
      where: { id: threadId, handlerId: viewer.id },
      data: { handlerId: null, handlerSeenAt: null },
    });
    if (released.count === 1)
      void this.publishToStaff(SUPPORT_LOCK_EVENT, { threadId, handler: null });
    return { handler: null, isMine: false };
  }

  /** The live handler's id (for calls: a member's call rings only them). Null when free or on any error. */
  async activeHandlerId(threadId: string): Promise<string | null> {
    try {
      const thread = await this.prisma.supportThread.findUnique({
        where: { id: threadId },
        select: { handlerId: true, handlerSeenAt: true },
      });
      return thread ? liveHandlerId(thread) : null;
    } catch {
      return null;
    }
  }

  private async nameOf(userId: string) {
    return (
      (
        await this.prisma.user.findUnique({
          where: { id: userId },
          select: { name: true },
        })
      )?.name ?? null
    );
  }

  /**
   * Read ticks of this thread (owner, 2026-12-12), the same idea as an order chat's: how far the **other** side has
   * read it. A member learns only that "Support" has read, never which staff member; staff learn how far the member
   * has read. Read-only: nothing is written here.
   */
  async getReadState(
    viewer: Viewer,
    threadId: string,
  ): Promise<{ otherReadAt: Date | null }> {
    const thread = await this.loadAuthorizedThread(viewer, threadId);
    const marks = await this.prisma.supportThread.findUnique({
      where: { id: threadId },
      select: { lastStaffReadAt: true, lastMemberReadAt: true },
    });
    // Staff look at the member's mark; the member looks at the staff's shared one.
    const otherReadAt =
      viewer.id === thread.memberId
        ? marks?.lastStaffReadAt
        : marks?.lastMemberReadAt;
    return { otherReadAt: otherReadAt ?? null };
  }

  async markRead(viewer: Viewer, threadId: string) {
    const thread = await this.loadAuthorizedThread(viewer, threadId);
    const isStaff = isSupportStaff(viewer.role);
    await this.prisma.supportThread.update({
      where: { id: threadId },
      data: isStaff
        ? { lastStaffReadAt: new Date() }
        : { lastMemberReadAt: new Date() },
    });
    // Staff share one read mark per thread: every staff member's count drops, so tell them all.
    if (isStaff)
      void this.publishToStaff('supportRead', {
        threadId,
        memberId: thread.memberId,
      });
    return { ok: true };
  }

  /** Staff: unread messages from members, per list, for the rail's counts. */
  async unreadForStaff(viewer: Viewer): Promise<SupportUnreadSummary> {
    this.assertStaff(viewer);
    const rows = await this.prisma.$queryRaw<
      Array<{ role: string; count: number }>
    >`
      SELECT u."role"::text AS "role", COUNT(*)::int AS "count"
      FROM "SupportMessage" m
      JOIN "SupportThread" t ON t."id" = m."threadId"
      JOIN "User" u ON u."id" = t."memberId"
      WHERE m."senderId" = t."memberId"
        AND (t."lastStaffReadAt" IS NULL OR m."createdAt" > t."lastStaffReadAt")
      GROUP BY u."role"`;
    const summary: SupportUnreadSummary = {
      PARTNER: 0,
      SPECIALIST: 0,
      CLIENT: 0,
      total: 0,
    };
    for (const row of rows) {
      if (
        row.role === 'PARTNER' ||
        row.role === 'SPECIALIST' ||
        row.role === 'CLIENT'
      )
        summary[row.role] += row.count;
      summary.total += row.count;
    }
    return summary;
  }

  /**
   * Live alert of a new message, to the other side only: the member when staff wrote, every staff member who answers
   * support when the member wrote. Best effort: the message is already saved, so a failure is only logged.
   */
  private async notify(
    thread: { id: string; memberId: string },
    alert: SupportNotification,
  ) {
    if (!this.events) return;
    try {
      if (alert.fromSupport) {
        this.events.publishToUser(
          thread.memberId,
          'supportNotification',
          alert,
        );
        this.pushAway([thread.memberId], {
          title: 'Support',
          body: alert.preview,
          tag: `support-${thread.id}`,
        });
        // Other staff: their list shows the new last message.
        await this.publishToStaff('supportUpdated', {
          threadId: thread.id,
          memberId: thread.memberId,
        });
        return;
      }
      const member = await this.prisma.user.findUnique({
        where: { id: thread.memberId },
        select: { name: true, role: true },
      });
      const staffIds = await this.publishToStaff('supportNotification', {
        ...alert,
        memberId: thread.memberId,
        memberName: member?.name ?? null,
        memberRole: member?.role,
      });
      this.pushAway(staffIds, {
        title: member?.name || 'Support chat',
        body: alert.preview,
        tag: `support-${thread.id}`,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Support alert not sent: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Shows the notification on the browsers of the ones whose app is closed. Someone whose app is open is left
   * out on purpose: their page already rings and pops the toast, so a push as well is the same news twice.
   */
  private pushAway(userIds: string[], notification: PushNotification) {
    for (const userId of userIds)
      if (!this.presence?.isUserOnline(userId))
        void this.push?.sendToUser(userId, notification);
  }

  /** Returns the staff it reached, so the same list can be pushed to without asking the database twice. */
  private async publishToStaff(
    event: string,
    payload: unknown,
  ): Promise<string[]> {
    if (!this.events) return [];
    try {
      const staff = await this.prisma.user.findMany({
        where: { role: { in: supportStaffRoles() } },
        select: { id: true },
      });
      for (const person of staff)
        this.events.publishToUser(person.id, event, payload);
      return staff.map((person) => person.id);
    } catch (err: unknown) {
      this.logger.warn(
        `Support staff event ${event} not sent: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private getOrCreateThread(memberId: string) {
    return this.prisma.supportThread.upsert({
      where: { memberId },
      update: {},
      create: { memberId },
      select: { id: true },
    });
  }

  /** Staff may open any thread; a member only their own. Anyone else is turned away. */
  private async loadAuthorizedThread(viewer: Viewer, threadId: string) {
    const thread = await this.prisma.supportThread.findUnique({
      where: { id: threadId },
      select: { id: true, memberId: true },
    });
    if (!thread) throw new NotFoundException('Conversation not found');
    if (!isSupportStaff(viewer.role) && thread.memberId !== viewer.id) {
      throw new ForbiddenException('This conversation is not yours');
    }
    return thread;
  }

  private assertStaff(viewer: Viewer) {
    if (!isSupportStaff(viewer.role))
      throw new ForbiddenException('Only platform staff can do this');
  }

  private assertMember(viewer: Viewer) {
    if (!isSupportMember(viewer.role))
      throw new ForbiddenException(
        'Support chat is for partners, specialists and clients',
      );
  }
}
