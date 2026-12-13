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
import { ROLES_KEY, Roles } from './roles.decorator';
import { COUNSELOR_MAY_KEY } from '../counselor-permissions';

const guardsOn = (target: object, key?: string) =>
  (Reflect.getMetadata(
    GUARDS_METADATA,
    key ? (target as Record<string, object>)[key] : target,
  ) ?? []) as unknown[];

describe('@Auth()', () => {
  /*
   * Both guards, always, and JwtAuthGuard first: RolesGuard reads `request.user`, which JwtAuthGuard puts
   * there. RolesGuard used to be left off when no role was named here, so a controller naming its roles route
   * by route added `@UseGuards(RolesGuard)` itself — which, class decorators applying bottom-up, landed BEFORE
   * JwtAuthGuard and refused everyone with "Access denied: User not authenticated". Eleven controllers were in
   * that state. With no roles to check RolesGuard returns true at once, so it is free to have it everywhere.
   */
  it('signs the user in first, then checks the role, always in that order', () => {
    @Auth()
    @Controller()
    class PlainController {}

    expect(guardsOn(PlainController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, PlainController)).toBeUndefined();
  });

  it('registers both guards when the roles are named route by route', () => {
    @Auth()
    @Controller('things')
    class RoutesNameTheirOwnRoles {
      @Roles(UserRole.ADMIN)
      @Get()
      list() {
        return [];
      }
    }

    // The order is what matters: the role check must not run before the user exists.
    expect(guardsOn(RoutesNameTheirOwnRoles)).toEqual([
      JwtAuthGuard,
      RolesGuard,
    ]);
    expect(
      Reflect.getMetadata(ROLES_KEY, RoutesNameTheirOwnRoles.prototype.list),
    ).toEqual([UserRole.ADMIN]);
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

  /*
   * A counselor switch with no role list: the guard is on, but RolesGuard passes everyone through when no role
   * is required, so the switch alone still gates nothing. Name the roles it is an exception to.
   */
  it('keeps both guards when only counselor switches are given', () => {
    @Auth([], 'canHoldOrders')
    @Controller()
    class OnlyKeysController {}

    expect(guardsOn(OnlyKeysController)).toEqual([JwtAuthGuard, RolesGuard]);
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
