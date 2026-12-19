import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  isSupportStaff,
  supportStaffRoles,
  SupportChatService,
} from '../../support-chat/support-chat.service';
import { CallScopeAccess, CallScopeResolver, CallUser } from '../call.types';
import { CallLog, callLogPreview, callLogText } from '../call-log';
import { supportIdentityOf } from '../../company-profile/company-showcase';
import {
  COMPANY_SETTING_KEY,
  readSetting,
} from '../../../common/setting-store';

/*
 * 1-to-1 call in a support thread (staff ⇄ one partner, specialist or client). Same rule as the support chat:
 * - the member (partner / specialist / client) calls: every active support staff member rings (admin, manager,
 *   support); the first who answers takes the call and the others stop ringing;
 * - staff call: only that member rings;
 * - support lock: while one staff member handles the thread, a member's call rings only them (the web also hides
 *   the call button from other staff; not refused here, since resolve also runs when answering and joining);
 * - members never learn which staff member they talk to: staff are shown as the Support identity an admin set in
 *   Settings > Support (its picture and head), exactly as the support chat's header and chat list show it; nothing
 *   set there falls back to the company profile, and then to the word "Support".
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

    const memberName =
      thread.member?.name?.trim() ||
      (isStaff ? 'Member' : user.name?.trim() || 'Member');

    /*
     * Staff are "Support" to the member: the same picture and head the member sees on the Support chat, set in
     * Settings > Support alone (owner, 2026-12-18), so changing it there changes the call card, the ring and the
     * call's history line too. A ring cannot show a skeleton, so an unset head falls back to the word "Support".
     */
    const saved = await readSetting<{ showcase?: unknown }>(
      this.prisma,
      COMPANY_SETTING_KEY,
    );
    const support = supportIdentityOf(
      saved ? { showcase: saved.value.showcase ?? null } : null,
    );
    const supportName = support.name || 'Support';

    if (isStaff) {
      return {
        ringUserIds: [thread.memberId],
        title: supportName,
        maxParticipants: 2,
        displayName: supportName,
        displayPhoto: support.logoUrl,
        // The staff member's own card shows who they are calling, not "Support" (owner, 2026-12-10).
        peer: { name: memberName, photo: thread.member?.profilePhoto ?? null },
      };
    }

    const staff = await this.prisma.user.findMany({
      where: {
        role: { in: supportStaffRoles() },
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });
    // The support lock (support-chat): who is handling this thread now, if anyone.
    const handlerId = await this.supportChat.activeHandlerId(threadId);
    // Handled by someone who can still take calls: only they ring. Otherwise every support staff member, as before.
    const ringIds =
      handlerId && staff.some((person) => person.id === handlerId)
        ? [handlerId]
        : staff.map((person) => person.id);
    return {
      ringUserIds: ringIds,
      title: `${supportName} call · ${memberName}`,
      maxParticipants: 2,
      displayName: memberName,
      displayPhoto: thread.member?.profilePhoto ?? null,
      // The member's own card shows Support (the company logo), never their own name.
      peer: { name: supportName, photo: support.logoUrl },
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
