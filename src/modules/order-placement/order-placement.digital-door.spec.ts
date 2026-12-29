import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ServiceKind } from '@prisma/client';
import { OrderPlacementService } from './order-placement.service';

/*
 * The door a client cannot walk through (owner, 2026-12-29): a digital package is confirmed only after its
 * payment, so the cart endpoint refuses it. A digital custom request is not checked at all -- it is placed first
 * and paid for later -- and Home & Field is untouched.
 */
function build(kind: ServiceKind | null) {
  const prisma = {
    serviceCategory: {
      findFirst: jest
        .fn()
        .mockResolvedValue(kind === null ? null : { id: 'cat-1', kind }),
    },
    service: {
      findFirst: jest
        .fn()
        .mockResolvedValue(kind === null ? null : { category: { kind } }),
    },
  };
  const service = new OrderPlacementService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, prisma };
}

describe('OrderPlacementService.assertNotDigital', () => {
  it('refuses a digital package picked by a client', async () => {
    const { service } = build(ServiceKind.DIGITAL);
    await expect(
      service.assertNotDigital({ categoryId: 'cat-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a digital sub-service picked by a client', async () => {
    const { service } = build(ServiceKind.DIGITAL);
    await expect(
      service.assertNotDigital({ serviceId: 'svc-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lets a Home & Field order through untouched', async () => {
    const { service } = build(ServiceKind.HOME);
    await expect(
      service.assertNotDigital({ categoryId: 'cat-1' }),
    ).resolves.toBeUndefined();
  });

  it('asks nothing when no service was named', async () => {
    const { service, prisma } = build(ServiceKind.DIGITAL);
    await expect(service.assertNotDigital({})).resolves.toBeUndefined();
    expect(prisma.serviceCategory.findFirst).not.toHaveBeenCalled();
    expect(prisma.service.findFirst).not.toHaveBeenCalled();
  });

  it('still says "not found" for a main service that does not exist', async () => {
    const { service } = build(null);
    await expect(
      service.assertNotDigital({ categoryId: 'gone' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
