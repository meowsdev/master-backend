import { SetMetadata } from '@nestjs/common';
import { UserRole } from '@prisma/client';

/*
 * What counselors may do beyond every order and its chat (which every staff role has). One global set for the whole
 * COUNSELOR role, switched on and off by an admin (PlatformSetting.counselorPermissions). The names match the web's
 * StaffPermissions (master-web/lib/roles.ts), so one switch shows the button there and opens the API here.
 *
 * Never in this list: managing staff and these permissions themselves (ADMIN only), so a counselor can never give
 * themselves more.
 */
export const COUNSELOR_PERMISSION_KEYS = [
  'canManageServices',
  'canChatWithMembers',
  'canViewMemberDetails',
  'canAddMembers',
  'canBanMembers',
  'canManageSpecialists',
  'canCreateOrders',
  'canAssignOrders',
  'canSendToRevision',
  'canReviewExpenses',
  'canSetCommission',
  'canManagePayouts',
  'canViewEarnings',
  'canManageDues',
  'canViewLevels',
  'canManageLevels',
  'canViewKyc',
  'canReviewKyc',
  'canModerateReviews',
  'canHoldOrders',
  'canChangeOrderStatus',
  'canIssueQuotations',
  'canSendBroadcasts',
  'canManageWelcomeBanner',
  'canEditCompanyProfile',
  'canSeePhoneNumbers',
  'canHandoverOrders',
] as const;

export type CounselorPermissionKey = (typeof COUNSELOR_PERMISSION_KEYS)[number];
export type CounselorPermissions = Record<CounselorPermissionKey, boolean>;

/** Every switch off: a counselor sees every order and its chat, nothing else (as before this existed). */
export const NO_COUNSELOR_PERMISSIONS: CounselorPermissions =
  Object.fromEntries(
    COUNSELOR_PERMISSION_KEYS.map((key) => [key, false]),
  ) as CounselorPermissions;

/** Reads a stored value safely: unknown keys are dropped, anything not exactly true is off. */
export function toCounselorPermissions(value: unknown): CounselorPermissions {
  const stored =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {};
  return Object.fromEntries(
    COUNSELOR_PERMISSION_KEYS.map((key) => [key, stored[key] === true]),
  ) as CounselorPermissions;
}

/*
 * What every counselor may do, fixed (owner, 2026-12-07: the admin's switch panel was closed). Counselors work the
 * orders and support exactly as an admin does, on the same screens:
 * - orders: create, send to a partner, status, hold, quotation, cost review, revision, request approvals, handover;
 * - support: chat, member details, add members and specialists, verification papers and approving partners, ban,
 *   full phone numbers, the Due and level chips.
 * Never: services, commission, payouts, earnings, level settings, review moderation, broadcasts, the welcome banner,
 * the company profile, staff.
 */
export const COUNSELOR_FIXED_PERMISSIONS: CounselorPermissions =
  toCounselorPermissions({
    canChatWithMembers: true,
    canViewMemberDetails: true,
    canAddMembers: true,
    canBanMembers: true,
    canManageSpecialists: true,
    canCreateOrders: true,
    canAssignOrders: true,
    canSendToRevision: true,
    canReviewExpenses: true,
    canManageDues: true,
    canViewLevels: true,
    canViewKyc: true,
    canReviewKyc: true,
    canHoldOrders: true,
    canChangeOrderStatus: true,
    canIssueQuotations: true,
    canSeePhoneNumbers: true,
    canHandoverOrders: true,
  });

/*
 * The permissions every check (guards, services, sync helpers) reads, in memory so it is instant. Always the fixed set
 * above; tests may swap it.
 */
let current: CounselorPermissions = COUNSELOR_FIXED_PERMISSIONS;

export const setCounselorPermissionsCache = (
  permissions: CounselorPermissions,
) => {
  current = permissions;
};

export const counselorPermissionsSnapshot = (): CounselorPermissions => current;

/** True when this role is COUNSELOR and the admin switched `key` on. Any other role: false (they have their own rules). */
export const counselorMay = (
  role: UserRole | string | null | undefined,
  key: CounselorPermissionKey,
): boolean => role === UserRole.COUNSELOR && current[key] === true;

export const COUNSELOR_MAY_KEY = 'counselorMay';

/**
 * On an endpoint guarded by @Roles: a counselor may also use it while the admin has switched on ANY of these.
 * Everyone else is decided by @Roles exactly as before.
 */
export const CounselorMay = (...keys: CounselorPermissionKey[]) =>
  SetMetadata(COUNSELOR_MAY_KEY, keys);
