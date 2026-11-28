import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';

/*
 * Who may do what with roles and technicians. This is the single source of truth
 * (AGENTS.md §10); controllers and services use these, never their own lists.
 */

/**
 * Roles a person may pick for themselves while signing up. Every other role
 * (ADMIN, MANAGER, SUPPORT, TECHNICIAN) is granted by an administrator, otherwise
 * anyone could simply register as one.
 */
export const SELF_SERVICE_SIGNUP_ROLES: readonly UserRole[] = [
  UserRole.CUSTOMER,
  UserRole.PROVIDER,
  UserRole.COUNSELOR,
];

/**
 * Staff positions an admin can give from the website (admin/staff). ADMIN itself is not in the list:
 * a new admin is never made from the screen, so no admin account can quietly create another.
 */
export const GRANTABLE_STAFF_ROLES: readonly UserRole[] = [
  UserRole.MANAGER,
  UserRole.SUPPORT,
  UserRole.HR,
  UserRole.COUNSELOR,
];

/**
 * Staff who may open any order, read its chat and write into it. What else each of them may do
 * (assign, edit services, manage members) is decided per endpoint.
 */
export const ORDER_STAFF_ROLES: readonly UserRole[] = [
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.SUPPORT,
  UserRole.HR,
  UserRole.COUNSELOR,
];

/**
 * Staff who may put any running order on hold or resume it. The order's own provider and technician may too
 * (checked in the orders service).
 */
export const ORDER_HOLD_STAFF_ROLES: readonly UserRole[] = [UserRole.ADMIN, UserRole.MANAGER];

/** Staff who may set an order to any status at any time, with a reason (the order's status box). */
export const ORDER_STATUS_STAFF_ROLES: readonly UserRole[] = [UserRole.ADMIN];

export const isOrderStaff = (role?: UserRole | string | null): boolean =>
  role !== undefined && role !== null && (ORDER_STAFF_ROLES as readonly string[]).includes(role);

/**
 * Only these roles may create a technician for any provider, move one between providers, or put one on an
 * order through the general order update. A provider may add technicians to their OWN team only
 * (`technician-profile` my-team routes). Choosing which of a provider's OWN technicians works on an order is a separate,
 * narrower right of that order's provider and of an admin (`modules/order-technician`).
 */
export const TECHNICIAN_MANAGER_ROLES: readonly UserRole[] = [UserRole.ADMIN];

export const canManageTechnicians = (role?: UserRole | null): boolean =>
  role !== undefined && role !== null && TECHNICIAN_MANAGER_ROLES.includes(role);

export const TECHNICIAN_MANAGEMENT_DENIED_MESSAGE =
  'Only an administrator can create technicians or assign them to a provider or an order';

/** Throws unless the actor is allowed to manage technicians. */
export function assertCanManageTechnicians(role?: UserRole | null): void {
  if (!canManageTechnicians(role)) {
    throw new ForbiddenException(TECHNICIAN_MANAGEMENT_DENIED_MESSAGE);
  }
}
