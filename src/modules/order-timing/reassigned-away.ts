import { PrismaService } from '../../prisma/prisma.service';
import { RemovedOrder } from './timing-rules';

/**
 * Orders an admin moved away from these providers (before they arrived) since `since`, by provider: their side of
 * punctuality, which the orders themselves no longer show (they belong to the new provider now). One provider, a
 * list of them, or every provider (no ids).
 */
export async function reassignedAway(
  prisma: PrismaService,
  since: Date,
  providerIds?: string | string[],
): Promise<Map<string, RemovedOrder[]>> {
  // Never lets this history break a score: unreadable means "none".
  let rows: Array<{
    fromProviderId: string;
    arrivalLateMin: number | null;
    noShowConfirmed: boolean;
  }> = [];
  try {
    rows = await prisma.orderReassignment.findMany({
      where: {
        state: 'DONE',
        doneAt: { gte: since },
        ...(providerIds === undefined
          ? {}
          : {
              fromProviderId: Array.isArray(providerIds)
                ? { in: providerIds }
                : providerIds,
            }),
      },
      select: {
        fromProviderId: true,
        arrivalLateMin: true,
        noShowConfirmed: true,
      },
    });
  } catch {
    rows = [];
  }
  const byProvider = new Map<string, RemovedOrder[]>();
  for (const row of rows) {
    const list = byProvider.get(row.fromProviderId) ?? [];
    list.push({
      arrivalLateMin: row.arrivalLateMin ?? 0,
      noShowConfirmed: row.noShowConfirmed,
    });
    byProvider.set(row.fromProviderId, list);
  }
  return byProvider;
}
