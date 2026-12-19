import { UserRole } from '@prisma/client';

/** How long a request or a job's costs wait for an admin before a partner with auto-approval on is approved. */
export const AUTO_APPROVE_AFTER_MS = 60 * 60 * 1000;

/**
 * Who approves on their own (partner's autoApproveRequests on, nobody answered within the hour): acts with an
 * admin's rights, saves no user id (decidedById / reviewedById stay null) and is named in the history.
 */
export const AUTO_APPROVER = {
  id: '',
  role: UserRole.ADMIN,
  name: 'Auto-approval (1 hour)',
} as const;
