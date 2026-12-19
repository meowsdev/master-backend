import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { canSeeFullPhoneNumbers } from '../../common/contact-privacy';
import {
  isSupportStaff,
  supportStaffRoles,
} from '../support-chat/support-chat.service';
import {
  COUNSELOR_FIXED_PERMISSIONS,
  COUNSELOR_MAY_KEY,
  NO_COUNSELOR_PERMISSIONS,
  counselorMay,
  setCounselorPermissionsCache,
  toCounselorPermissions,
} from './counselor-permissions';
import { ROLES_KEY } from './decorators/roles.decorator';
import { RolesGuard } from './guards/roles.guard';
import {
  canManageSpecialists,
  isHoldStaff,
  isStatusStaff,
} from './role-policy';

function guardFor(roles: UserRole[], counselorKeys?: string[]) {
  const reflector = {
    getAllAndOverride: jest.fn((key: string) =>
      key === ROLES_KEY
        ? roles
        : key === COUNSELOR_MAY_KEY
          ? counselorKeys
          : undefined,
    ),
  };
  const guard = new RolesGuard(reflector as unknown as Reflector);
  const run = (role: UserRole) =>
    guard.canActivate({
      getHandler: () => null,
      getClass: () => null,
      switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
    } as never);
  return run;
}

describe('counselor permissions', () => {
  afterEach(() => setCounselorPermissionsCache(NO_COUNSELOR_PERMISSIONS));

  it('fixed set (owner, 2026-12-07): orders and support like an admin, never money, services or staff', () => {
    setCounselorPermissionsCache(COUNSELOR_FIXED_PERMISSIONS);
    for (const key of [
      'canChangeOrderStatus',
      'canHoldOrders',
      'canIssueQuotations',
      'canHandoverOrders',
      'canChatWithMembers',
      'canReviewKyc',
      'canBanMembers',
      'canSeePhoneNumbers',
    ] as const) {
      expect(counselorMay(UserRole.COUNSELOR, key)).toBe(true);
    }
    for (const key of [
      'canManageServices',
      'canSetCommission',
      'canManagePayouts',
      'canViewEarnings',
      'canManageLevels',
      'canModerateReviews',
      'canSendBroadcasts',
      'canManageWelcomeBanner',
      'canEditCompanyProfile',
    ] as const) {
      expect(counselorMay(UserRole.COUNSELOR, key)).toBe(false);
    }
    expect(isSupportStaff(UserRole.COUNSELOR)).toBe(true);
    expect(isStatusStaff(UserRole.COUNSELOR)).toBe(true);
  });

  it('reads stored switches safely: unknown keys dropped, only true is on', () => {
    const permissions = toCounselorPermissions({
      canManagePayouts: true,
      canViewKyc: 'yes',
      canManageStaff: true,
    });
    expect(permissions.canManagePayouts).toBe(true);
    expect(permissions.canViewKyc).toBe(false);
    expect(permissions).not.toHaveProperty('canManageStaff');
    expect(toCounselorPermissions(null)).toEqual(NO_COUNSELOR_PERMISSIONS);
  });

  it('all off by default: a counselor passes nothing extra (fails closed)', () => {
    const run = guardFor([UserRole.ADMIN], ['canManagePayouts']);
    expect(() => run(UserRole.COUNSELOR)).toThrow(ForbiddenException);
    expect(counselorMay(UserRole.COUNSELOR, 'canManagePayouts')).toBe(false);
  });

  it('a switched-on permission opens only the endpoints that name it, and only for counselors', () => {
    setCounselorPermissionsCache(
      toCounselorPermissions({ canManagePayouts: true }),
    );
    expect(
      guardFor([UserRole.ADMIN], ['canManagePayouts'])(UserRole.COUNSELOR),
    ).toBe(true);
    expect(() =>
      guardFor([UserRole.ADMIN], ['canViewEarnings'])(UserRole.COUNSELOR),
    ).toThrow(ForbiddenException);
    expect(() => guardFor([UserRole.ADMIN])(UserRole.COUNSELOR)).toThrow(
      ForbiddenException,
    );
    // Other roles are untouched by the switches.
    expect(() =>
      guardFor([UserRole.ADMIN], ['canManagePayouts'])(UserRole.SUPPORT),
    ).toThrow(ForbiddenException);
    expect(
      guardFor([UserRole.ADMIN], ['canManagePayouts'])(UserRole.ADMIN),
    ).toBe(true);
    expect(counselorMay(UserRole.MANAGER, 'canManagePayouts')).toBe(false);
  });

  it('service-level checks follow the switches', () => {
    expect(isHoldStaff(UserRole.COUNSELOR)).toBe(false);
    expect(isStatusStaff(UserRole.COUNSELOR)).toBe(false);
    expect(canManageSpecialists(UserRole.COUNSELOR)).toBe(false);
    expect(canSeeFullPhoneNumbers(UserRole.COUNSELOR)).toBe(false);
    expect(isSupportStaff(UserRole.COUNSELOR)).toBe(false);
    expect(supportStaffRoles()).not.toContain(UserRole.COUNSELOR);

    setCounselorPermissionsCache(
      toCounselorPermissions({
        canHoldOrders: true,
        canChangeOrderStatus: true,
        canManageSpecialists: true,
        canSeePhoneNumbers: true,
        canChatWithMembers: true,
      }),
    );
    expect(isHoldStaff(UserRole.COUNSELOR)).toBe(true);
    expect(isStatusStaff(UserRole.COUNSELOR)).toBe(true);
    expect(canManageSpecialists(UserRole.COUNSELOR)).toBe(true);
    expect(canSeeFullPhoneNumbers(UserRole.COUNSELOR)).toBe(true);
    expect(isSupportStaff(UserRole.COUNSELOR)).toBe(true);
    expect(supportStaffRoles()).toContain(UserRole.COUNSELOR);
    // HR has no switches.
    expect(isHoldStaff(UserRole.HR)).toBe(false);
  });
});
