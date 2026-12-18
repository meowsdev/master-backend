import { ActivityLogType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Missed follow-ups of held orders since `since`, counted by partner: one partner, a list, or everyone (no ids).
 * Never lets this break a score: unreadable means none.
 */
export async function followUpMissesSince(
  prisma: PrismaService,
  since: Date,
  partnerIds?: string | string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  try {
    const rows = await prisma.activityLog.findMany({
      where: {
        type: ActivityLogType.ORDER_FOLLOW_UP_MISS,
        createdAt: { gte: since },
        ...(partnerIds === undefined
          ? {}
          : {
              partnerId: Array.isArray(partnerIds)
                ? { in: partnerIds }
                : partnerIds,
            }),
      },
      select: { partnerId: true },
    });
    for (const row of rows)
      if (row.partnerId)
        counts.set(row.partnerId, (counts.get(row.partnerId) ?? 0) + 1);
  } catch {
    // none
  }
  return counts;
}
