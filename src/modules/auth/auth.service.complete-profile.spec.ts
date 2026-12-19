// @nestjs/jwt ships ESM that Jest cannot load; AuthService only needs the type here.
jest.mock('@nestjs/jwt', () => ({ JwtService: class JwtService {} }));

import { BadRequestException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { LocationsService } from '../locations/locations.service';

describe('AuthService.completeProfile (location is optional)', () => {
  const locations = new LocationsService();
  const [district] = locations.getDistricts();
  const [upazila] = locations.getUpazilas(district.id);
  const otherDistrict = locations.getDistricts()[1];

  const buildService = (existing: { name: string | null; role?: string }) => {
    const update = jest.fn<unknown, [{ data: { role: string } }]>();
    const user = {
      id: 'u1',
      role: 'CLIENT',
      email: null,
      username: null,
      districtId: null,
      upazilaId: null,
      profilePhoto: null,
      ...existing,
    };
    const prisma = {
      user: {
        findUnique: jest.fn(({ where }) =>
          Promise.resolve(where.id ? user : null),
        ),
        update,
      },
      $transaction: jest.fn((run) =>
        run({ user: { update }, clientProfile: { upsert: jest.fn() } }),
      ),
    };
    const service = new AuthService(
      prisma as never,
      {} as never,
      {} as never,
      locations,
    );
    // ensureProfile and the final read touch tables irrelevant to this rule
    jest
      .spyOn(service as never, 'ensureProfile')
      .mockResolvedValue(undefined as never);
    jest.spyOn(service, 'getMe').mockResolvedValue({} as never);
    return { service, update };
  };

  const newAccount = { fullName: 'Alif Khan', username: 'alif_khan' };

  it('creates a new account without a location', async () => {
    const { service, update } = buildService({ name: null });
    await expect(
      service.completeProfile('u1', newAccount),
    ).resolves.toBeDefined();
    expect(update).toHaveBeenCalled();
  });

  it('still requires a username for a new account', async () => {
    const { service } = buildService({ name: null });
    await expect(
      service.completeProfile('u1', { fullName: 'Alif Khan' }),
    ).rejects.toThrow(/username/);
  });

  it('accepts a real district + upazila pair', async () => {
    const { service } = buildService({ name: null });
    await expect(
      service.completeProfile('u1', {
        ...newAccount,
        districtId: district.id,
        upazilaId: upazila.id,
      }),
    ).resolves.toBeDefined();
  });

  it('rejects a district without an upazila', async () => {
    const { service } = buildService({ name: null });
    await expect(
      service.completeProfile('u1', { ...newAccount, districtId: district.id }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an upazila from another district', async () => {
    const { service } = buildService({ name: null });
    await expect(
      service.completeProfile('u1', {
        ...newAccount,
        districtId: otherDistrict.id,
        upazilaId: upazila.id,
      }),
    ).rejects.toThrow(/does not belong/);
  });

  it('lets an existing user clear the location with both null', async () => {
    const { service } = buildService({ name: 'Alif' });
    await expect(
      service.completeProfile('u1', { districtId: null, upazilaId: null }),
    ).resolves.toBeDefined();
  });

  it('rejects clearing only one half', async () => {
    const { service } = buildService({ name: 'Alif' });
    await expect(
      service.completeProfile('u1', {
        districtId: null,
        upazilaId: upazila.id,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('staff roles cannot be chosen at sign-up', () => {
    // COUNSELOR is staff (every order and its chat): only an admin gives it, from the Staff screen.
    it.each(['ADMIN', 'MANAGER', 'SUPPORT', 'SPECIALIST', 'HR', 'COUNSELOR'])(
      '%s is refused',
      async (role) => {
        const { service } = buildService({ name: null });
        await expect(
          service.completeProfile('u1', { ...newAccount, role: role as never }),
        ).rejects.toThrow(/can only be granted by an administrator/);
      },
    );

    it.each(['CLIENT', 'PARTNER'])('%s is still allowed', async (role) => {
      const { service, update } = buildService({ name: null });
      await expect(
        service.completeProfile('u1', { ...newAccount, role: role as never }),
      ).resolves.toBeDefined();
      expect(update.mock.calls[0][0].data.role).toBe(role);
    });
  });

  describe('a role given by an admin or the seed never changes from the profile form', () => {
    it.each([
      'ADMIN',
      'PARTNER',
      'SPECIALIST',
      'MANAGER',
      'SUPPORT',
      'HR',
      'COUNSELOR',
    ])(
      'a nameless %s saving the first-visit form (which sends CLIENT) keeps their role',
      async (given) => {
        const { service, update } = buildService({ name: null, role: given });
        await expect(
          service.completeProfile('u1', { ...newAccount, role: 'CLIENT' }),
        ).resolves.toBeDefined();
        expect(update.mock.calls[0][0].data.role).toBe(given);
      },
    );

    it('a named account keeps its role when the form sends none', async () => {
      const { service, update } = buildService({ name: 'Alif', role: 'ADMIN' });
      await service.completeProfile('u1', { fullName: 'Alif K' });
      expect(update.mock.calls[0][0].data.role).toBe('ADMIN');
    });
  });
});
