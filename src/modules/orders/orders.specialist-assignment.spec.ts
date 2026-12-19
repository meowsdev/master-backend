import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { OrdersService } from './orders.service';

/** Prisma is never reached: the role check must run (and fail) first. */
const service = new OrdersService({} as never, {} as never);
const specialistId = 'c1b5f10e-656a-4d4f-8f63-7c5d60fb3d5d';

// ADMIN and counselors (fixed set since 2026-12-07) may; nobody else.
describe('assigning a specialist to an order is ADMIN (and counselor) only', () => {
  const nonAdmins = [
    UserRole.CLIENT,
    UserRole.PARTNER,
    UserRole.SPECIALIST,
    UserRole.MANAGER,
    UserRole.SUPPORT,
  ];

  it.each(nonAdmins)(
    '%s cannot set specialistId when updating an order',
    async (role) => {
      await expect(
        service.update(
          'order-1',
          { specialistId },
          {
            id: 'u1',
            role,
          },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    },
  );

  it.each(nonAdmins)(
    '%s cannot pick a specialist when creating an order',
    async (role) => {
      await expect(
        service.create({ specialistId, serviceId: 's1' } as never, {
          id: 'u1',
          role,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    },
  );

  it('a request without any user cannot pick a specialist either', async () => {
    await expect(
      service.create({ specialistId, serviceId: 's1' } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
