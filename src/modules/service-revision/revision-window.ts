import { RevisionStatus } from '@prisma/client';
import { DAY_MS } from '../../common/time';

/** Service warranty: a completed order can be sent back for revision (re-touch / re-work) for this long. */
export const REVISION_WINDOW_DAYS = 7;

/** A revision the partner still has to finish. */
export const OPEN_REVISION_STATUSES: readonly RevisionStatus[] = [
  RevisionStatus.REQUESTED,
  RevisionStatus.ACCEPTED,
];

export const hasOpenRevision = (
  revisions: ReadonlyArray<{ revisionStatus: RevisionStatus | string }> = [],
) =>
  revisions.some((revision) =>
    (OPEN_REVISION_STATUSES as readonly string[]).includes(
      revision.revisionStatus,
    ),
  );

/**
 * The last moment a revision may be requested: 7 days after the order was first completed. Finishing a
 * revision does not restart the clock. Null when the order was never completed.
 */
export function revisionDeadline(order: {
  completedAt?: Date | string | null;
}): Date | null {
  if (!order.completedAt) return null;
  return new Date(
    new Date(order.completedAt).getTime() + REVISION_WINDOW_DAYS * DAY_MS,
  );
}

/**
 * How many free revisions a digital order includes when nothing says otherwise (owner, 2026-12-29). A package
 * option may carry its own number (Basic / Standard 3, Premium 6) and a counselor may raise one order's, but
 * an order that names neither gets this.
 */
export const DEFAULT_DIGITAL_REVISIONS = 3;

/** This order's allowance: its own copy, or the platform default. */
export const revisionsAllowedFor = (order: {
  revisionAllowance: number | null;
}) => order.revisionAllowance ?? DEFAULT_DIGITAL_REVISIONS;

/**
 * Revisions counted against the allowance: the deliver → send back → deliver again loop, before the client
 * accepts the work. The 7-day service warranty after a completed order is the guarantee, not an iteration of
 * the job, so it is never counted and never capped (it carries a `warrantyExpiresAt`, which these do not).
 */
export const countsAgainstAllowance = (revision: {
  warrantyExpiresAt: Date | string | null;
}) => revision.warrantyExpiresAt === null;
