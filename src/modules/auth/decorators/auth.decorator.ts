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
    // RolesGuard reads the metadata below; with no roles it passes everyone through, so it is only
    // added when it has something to check.
    UseGuards(JwtAuthGuard, ...(required.length > 0 ? [RolesGuard] : [])),
    ...(required.length > 0 ? [Roles(...required)] : []),
    ...(counselorKeys.length > 0 ? [CounselorMay(...counselorKeys)] : []),
    ApiBearerAuth('JWT-auth'),
    ApiUnauthorizedResponse({
      description: 'Not signed in, or the session expired',
    }),
  );
}
