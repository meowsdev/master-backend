import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import {
  assertCanManageSpecialists,
  canManageSpecialists,
  SELF_SERVICE_SIGNUP_ROLES,
} from './role-policy';

// ADMIN, and counselors (their fixed set includes specialists since 2026-12-07).
describe('role policy: specialists are managed by an ADMIN (and counselors) only', () => {
  it('lets only ADMIN and COUNSELOR manage specialists', () => {
    for (const role of Object.values(UserRole)) {
      expect(canManageSpecialists(role)).toBe(
        role === UserRole.ADMIN || role === UserRole.COUNSELOR,
      );
    }
  });

  it('denies a missing role', () => {
    expect(canManageSpecialists(undefined)).toBe(false);
    expect(canManageSpecialists(null)).toBe(false);
  });

  it('throws Forbidden for partners, clients, specialists, managers and support', () => {
    for (const role of [
      UserRole.PARTNER,
      UserRole.CLIENT,
      UserRole.SPECIALIST,
      UserRole.MANAGER,
      UserRole.SUPPORT,
    ]) {
      expect(() => assertCanManageSpecialists(role)).toThrow(
        ForbiddenException,
      );
    }
    expect(() => assertCanManageSpecialists(UserRole.ADMIN)).not.toThrow();
  });

  it('keeps every staff role out of self sign-up', () => {
    for (const role of [
      UserRole.ADMIN,
      UserRole.MANAGER,
      UserRole.SUPPORT,
      UserRole.SPECIALIST,
      UserRole.HR,
      UserRole.COUNSELOR,
    ]) {
      expect(SELF_SERVICE_SIGNUP_ROLES).not.toContain(role);
    }
  });
});
