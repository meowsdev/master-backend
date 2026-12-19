import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { UserRole } from '@prisma/client';
import { ROLES_KEY } from '../auth/decorators/roles.decorator';
import { SpecialistProfileController } from './specialist-profile.controller';

jest.mock('@nestjs/passport', () => ({ AuthGuard: () => class {} }));

/** Reads the HTTP method, path and required roles of every route of the controller. */
function routes() {
  const proto = SpecialistProfileController.prototype as unknown as Record<
    string,
    () => void
  >;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor')
    .map((name) => ({
      name,
      method: Reflect.getMetadata(
        METHOD_METADATA,
        proto[name],
      ) as RequestMethod,
      path: Reflect.getMetadata(PATH_METADATA, proto[name]) as string,
      roles: Reflect.getMetadata(ROLES_KEY, proto[name]) as
        UserRole[] | undefined,
    }));
}

describe('SpecialistProfileController access rules', () => {
  it('creating, attaching to a partner and deleting a specialist require ADMIN', () => {
    const all = routes();
    const create = all.find(
      (r) => r.method === RequestMethod.POST && r.path === '/',
    );
    const agency = all.find(
      (r) => r.method === RequestMethod.PATCH && r.path === ':id/agency',
    );
    const remove = all.find(
      (r) => r.method === RequestMethod.DELETE && r.path === ':id',
    );

    expect(create?.roles).toEqual([UserRole.ADMIN]);
    expect(agency?.roles).toEqual([UserRole.ADMIN]);
    expect(remove?.roles).toEqual([UserRole.ADMIN]);
  });

  it('lets only a PARTNER read and add to their own team', () => {
    const team = routes().filter((r) => r.path === 'my-team');
    expect(team.map((r) => r.method).sort()).toEqual(
      [RequestMethod.GET, RequestMethod.POST].sort(),
    );
    expect(
      team.every(
        (r) => r.roles?.length === 1 && r.roles[0] === UserRole.PARTNER,
      ),
    ).toBe(true);
  });

  it('lets only a PARTNER remove a specialist from their own team', () => {
    const remove = routes().find(
      (r) => r.method === RequestMethod.DELETE && r.path === 'my-team/:id',
    );
    expect(remove?.roles).toEqual([UserRole.PARTNER]);
  });

  it("lets every office staff role add to and remove from a partner's team", () => {
    const staffRoutes = routes().filter((r) =>
      r.path.startsWith('partner/:partnerUserId/team'),
    );
    expect(staffRoutes.map((r) => r.method).sort()).toEqual(
      [RequestMethod.POST, RequestMethod.DELETE].sort(),
    );
    for (const route of staffRoutes) {
      expect([...(route.roles ?? [])].sort()).toEqual(
        [
          UserRole.ADMIN,
          UserRole.MANAGER,
          UserRole.SUPPORT,
          UserRole.HR,
          UserRole.COUNSELOR,
        ].sort(),
      );
    }
  });

  it('has no self-service route that can create or move a specialist', () => {
    const selfPaths = routes().filter((r) => r.path === 'me');
    // `me` only reads; the one self-service write is the location update.
    expect(selfPaths.every((r) => r.method === RequestMethod.GET)).toBe(true);

    const location = routes().find((r) => r.path === 'me/location');
    expect(location?.method).toBe(RequestMethod.PATCH);
    expect(location?.roles).toEqual([UserRole.SPECIALIST]);
  });
});
