import { PrismaService } from '../../prisma/prisma.service';
import { RemovedOrder } from './timing-rules';

/**
 * Orders an admin moved away from these partners (before they arrived) since `since`, by partner: their side of
 * punctuality, which the orders themselves no longer show (they belong to the new partner now). One partner, a
 * list of them, or every partner (no ids).
 */
export async function reassignedAway(
  prisma: PrismaService,
  since: Date,
  partnerIds?: string | string[],
): Promise<Map<string, RemovedOrder[]>> {
  // Never lets this history break a score: unreadable means "none".
  let rows: Array<{
    fromPartnerId: string;
    arrivalLateMin: number | null;
    noShowConfirmed: boolean;
  }> = [];
  try {
    rows = await prisma.orderReassignment.findMany({
      where: {
        state: 'DONE',
        doneAt: { gte: since },
        ...(partnerIds === undefined
          ? {}
          : {
              fromPartnerId: Array.isArray(partnerIds)
                ? { in: partnerIds }
                : partnerIds,
            }),
      },
      select: {
        fromPartnerId: true,
        arrivalLateMin: true,
        noShowConfirmed: true,
      },
    });
  } catch {
    rows = [];
  }
  const byPartner = new Map<string, RemovedOrder[]>();
  for (const row of rows) {
    const list = byPartner.get(row.fromPartnerId) ?? [];
    list.push({
      arrivalLateMin: row.arrivalLateMin ?? 0,
      noShowConfirmed: row.noShowConfirmed,
    });
    byPartner.set(row.fromPartnerId, list);
  }
  return byPartner;
}
