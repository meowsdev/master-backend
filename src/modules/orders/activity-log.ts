import { ActivityLogType, Prisma } from '@prisma/client';

/*
 * The one writer of ActivityLog.
 *
 * Four history tables became one (see the model's comment in schema.prisma). Which columns a type fills is the
 * one rule the database cannot check for itself, so it is checked here instead: nothing else in the app writes to
 * that table, and every write goes through the function for its type. Reading is free -- the readers are each in
 * the service that owns that history.
 */

/** ORDER_ASSIGNMENT: how a pending order was sent out. */
export type AssignmentDetail = 'ASSIGN' | 'OFFER' | 'WAVE_ROUND';
/** ORDER_COUNSELOR: why the order changed hands. */
export type CounselorDetail = 'AUTO' | 'OWN' | 'HANDOVER' | 'REBALANCE';

type Writer = {
  activityLog: {
    create(args: {
      data: Prisma.ActivityLogUncheckedCreateInput;
    }): Promise<unknown>;
    createMany(args: Prisma.ActivityLogCreateManyArgs): Promise<unknown>;
  };
};

/** An admin or counselor sent the order to this partner. */
export function logAssignment(
  client: Writer,
  entry: {
    orderId: string;
    actorId: string;
    partnerId: string;
    detail: AssignmentDetail | string;
  },
) {
  return client.activityLog.create({
    data: { type: ActivityLogType.ORDER_ASSIGNMENT, ...entry },
  });
}

/** A fresh offer round: every partner it reopened for, written in one go. */
export function logAssignments(
  client: Writer,
  entries: {
    orderId: string;
    actorId: string;
    partnerId: string;
    detail: AssignmentDetail | string;
    createdAt?: Date;
  }[],
) {
  return client.activityLog.createMany({
    data: entries.map((entry) => ({
      type: ActivityLogType.ORDER_ASSIGNMENT,
      ...entry,
    })),
  });
}

/** The order moved from one counselor to another. `actorId` null means the app did it, not a person. */
export function logCounselorChange(
  client: Writer,
  entry: {
    orderId: string;
    fromUserId: string | null;
    toUserId: string;
    actorId: string | null;
    detail: CounselorDetail | string;
    reason: string | null;
  },
) {
  return client.activityLog.create({
    data: { type: ActivityLogType.ORDER_COUNSELOR, ...entry },
  });
}

/**
 * A held order's follow-up time passed with nothing done. Counted once per follow-up time, however many times a
 * late action is taken: that is what the unique on (type, orderId, at) is for.
 */
export function logFollowUpMiss(
  client: Writer,
  entry: { orderId: string; partnerId: string; at: Date },
) {
  return client.activityLog.createMany({
    data: [{ type: ActivityLogType.ORDER_FOLLOW_UP_MISS, ...entry }],
    skipDuplicates: true,
  });
}

/** An admin restricted, banned or freed a member. */
export function logModeration(
  client: Writer,
  entry: {
    userId: string;
    actorId: string;
    detail: string;
    reason: string | null;
  },
) {
  return client.activityLog.create({
    data: { type: ActivityLogType.USER_MODERATION, ...entry },
  });
}
