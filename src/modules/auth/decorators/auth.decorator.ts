import { applyDecorators, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { CounselorMay, CounselorPermissionKey } from '../counselor-permissions';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { Roles } from './roles.decorator';

/**
 * "Signed in" on a controller or a route, in one decorator.
 *
 * `@UseGuards(JwtAuthGuard)` was written 89 times and `@ApiBearerAuth('JWT-auth')` 56 more, nearly always
 * one above the other. Three lines of ceremony per controller is three chances to forget one — and
 * forgetting `@UseGuards` does not fail a build or a test, it just leaves the route open.
 *
 * Deliberately NOT a global guard: that would flip all 89 routes at once and need a `@Public()` on every
 * login, signup and catalogue route, where one miss locks real customers out of a live app. This keeps
 * every route's protection written on the route, and only stops repeating it.
 *
 * @example
 *   @Auth()                                      // signed in, any role
 *   @Auth(UserRole.ADMIN)                        // signed in and an admin
 *   @Auth([UserRole.ADMIN], 'canHoldOrders')     // ...or a counselor the admin allowed
 */
export function Auth(
  roles: UserRole | UserRole[] = [],
  ...counselorKeys: CounselorPermissionKey[]
) {
  const required = Array.isArray(roles) ? roles : [roles];
  return applyDecorators(
    /*
     * Both guards, always, and in this order: RolesGuard reads `request.user`, which JwtAuthGuard puts there.
     *
     * RolesGuard used to be added only when `Auth` itself named roles. A controller that instead names them
     * route by route then had to add `@UseGuards(RolesGuard)` of its own, and because class decorators apply
     * bottom-up that guard landed BEFORE JwtAuthGuard: it ran with no user and refused everyone with
     * "Access denied: User not authenticated". Eleven controllers were in that state. With no roles to check
     * RolesGuard returns true immediately, so adding it everywhere costs nothing and cannot be mis-ordered.
     */
    UseGuards(JwtAuthGuard, RolesGuard),
    ...(required.length > 0 ? [Roles(...required)] : []),
    ...(counselorKeys.length > 0 ? [CounselorMay(...counselorKeys)] : []),
    ApiBearerAuth('JWT-auth'),
    ApiUnauthorizedResponse({
      description: 'Not signed in, or the session expired',
    }),
  );
}
