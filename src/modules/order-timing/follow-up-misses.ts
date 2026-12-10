import { PrismaService } from '../../prisma/prisma.service';

/**
 * Missed follow-ups of held orders (OrderFollowUpMiss) since `since`, counted by provider: one provider, a list, or
 * everyone (no ids). Never lets this break a score: unreadable means none.
 */
export async function followUpMissesSince(
  prisma: PrismaService,
  since: Date,
  providerIds?: string | string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  try {
    const rows = await prisma.orderFollowUpMiss.findMany({
      where: {
        createdAt: { gte: since },
        ...(providerIds === undefined
          ? {}
          : {
              providerId: Array.isArray(providerIds)
                ? { in: providerIds }
                : providerIds,
            }),
      },
      select: { providerId: true },
    });
    for (const row of rows)
      counts.set(row.providerId, (counts.get(row.providerId) ?? 0) + 1);
  } catch {
    // none
  }
  return counts;
}
