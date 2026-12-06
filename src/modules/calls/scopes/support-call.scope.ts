import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  isSupportStaff,
  SUPPORT_STAFF_ROLES,
  SupportChatService,
} from '../../support-chat/support-chat.service';
import { CallScopeAccess, CallScopeResolver, CallUser } from '../call.types';
import { CallLog, callLogPreview, callLogText } from '../call-log';

/*
 * 1-to-1 call in a support thread (staff ⇄ one provider, technician or customer). Same rule as the support chat:
 * - the member (provider / technician / customer) calls: every active support staff member rings (admin, manager,
 *   support); the first who answers takes the call and the others stop ringing;
 * - staff call: only that member rings;
 * - members never learn which staff member they talk to: staff are shown as "Support", as in the chat.
 */
@Injectable()
export class SupportCallScope implements CallScopeResolver {
  readonly scope = 'SUPPORT' as const;
  readonly mode = 'DIRECT' as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly supportChat: SupportChatService,
  ) {}

  async resolve(user: CallUser, threadId: string): Promise<CallScopeAccess> {
    const thread = await this.prisma.supportThread.findUnique({
      where: { id: threadId },
      select: {
        memberId: true,
        member: { select: { name: true, profilePhoto: true } },
      },
    });
    if (!thread) throw new NotFoundException('Conversation not found');

    const isStaff = isSupportStaff(user.role);
    if (!isStaff && thread.memberId !== user.id)
      throw new ForbiddenException('This conversation is not yours');

    if (isStaff) {
      // Staff are "Support" to the member, so they show the company logo, as the support chat does.
      const company = await this.prisma.companyProfile.findUnique({
        where: { id: 'default' },
        select: { logoUrl: true },
      });
      return {
        ringUserIds: [thread.memberId],
        title: 'Support',
        maxParticipants: 2,
        displayName: 'Support',
        displayPhoto: company?.logoUrl ?? null,
      };
    }

    const staff = await this.prisma.user.findMany({
      where: {
        role: { in: [...SUPPORT_STAFF_ROLES] },
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });
    const memberName =
      thread.member?.name?.trim() || user.name?.trim() || 'Member';
    return {
      ringUserIds: staff.map((person) => person.id),
      title: `Support call · ${memberName}`,
      maxParticipants: 2,
      displayName: memberName,
      displayPhoto: thread.member?.profilePhoto ?? null,
    };
  }

  /** The call's history line in the support thread (a 'CALL' message); the other side is alerted if they missed it. */
  async recordCall(threadId: string, log: CallLog): Promise<void> {
    const answered = log.outcome === 'COMPLETED';
    await this.supportChat.recordCallLog(
      threadId,
      log.caller.userId,
      callLogText(log),
      { answered, preview: callLogPreview(log, answered) },
    );
  }
}
