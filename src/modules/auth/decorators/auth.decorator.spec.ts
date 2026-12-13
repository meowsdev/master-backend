/*
 * `@nestjs/passport` is ESM-only, so Jest cannot require the real `JwtAuthGuard` (the same reason
 * `SmsBalanceScheduler` keeps `@nestjs/schedule` out of `SmsService`). A stub `AuthGuard` is enough:
 * what this file checks is which guards and which metadata `@Auth()` attaches, not what they do.
 */
jest.mock('@nestjs/passport', () => ({
  AuthGuard: () => class StubAuthGuard {},
  PassportStrategy: () => class StubStrategy {},
}));

import { Controller, Get } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { UserRole } from '@prisma/client';
import { Auth } from './auth.decorator';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { ROLES_KEY } from './roles.decorator';
import { COUNSELOR_MAY_KEY } from '../counselor-permissions';

const guardsOn = (target: object, key?: string) =>
  (Reflect.getMetadata(
    GUARDS_METADATA,
    key ? (target as Record<string, object>)[key] : target,
  ) ?? []) as unknown[];

describe('@Auth()', () => {
  it('always puts JwtAuthGuard on, and nothing else when no role is named', () => {
    @Auth()
    @Controller()
    class PlainController {}

    expect(guardsOn(PlainController)).toEqual([JwtAuthGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, PlainController)).toBeUndefined();
  });

  it('adds RolesGuard and the role list for a single role', () => {
    @Auth(UserRole.ADMIN)
    @Controller()
    class AdminController {}

    expect(guardsOn(AdminController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, AdminController)).toEqual([
      UserRole.ADMIN,
    ]);
  });

  it('keeps every role of a list', () => {
    @Auth([UserRole.ADMIN, UserRole.MANAGER])
    @Controller()
    class StaffController {}

    expect(Reflect.getMetadata(ROLES_KEY, StaffController)).toEqual([
      UserRole.ADMIN,
      UserRole.MANAGER,
    ]);
  });

  it('carries the counselor switches through', () => {
    @Auth([UserRole.ADMIN], 'canHoldOrders', 'canManagePayouts')
    @Controller()
    class MixedController {}

    expect(guardsOn(MixedController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, MixedController)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(COUNSELOR_MAY_KEY, MixedController)).toEqual([
      'canHoldOrders',
      'canManagePayouts',
    ]);
  });

  /* A counselor switch without a role list would leave RolesGuard off and the switch unread. */
  it('still gates on roles when only counselor switches are given', () => {
    @Auth([], 'canHoldOrders')
    @Controller()
    class OnlyKeysController {}

    expect(guardsOn(OnlyKeysController)).toEqual([JwtAuthGuard]);
    expect(Reflect.getMetadata(COUNSELOR_MAY_KEY, OnlyKeysController)).toEqual([
      'canHoldOrders',
    ]);
  });

  it('works on a single route as well as a whole controller', () => {
    @Controller()
    class RouteController {
      @Auth(UserRole.ADMIN)
      @Get()
      secret() {
        return null;
      }
    }

    expect(guardsOn(RouteController.prototype, 'secret')).toEqual([
      JwtAuthGuard,
      RolesGuard,
    ]);
  });
});
