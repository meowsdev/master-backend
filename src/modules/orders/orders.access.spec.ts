import { ForbiddenException } from '@nestjs/common';
import { OrdersService } from './orders.service';

function build(
  options: {
    partnerProfileId?: string | null;
    clientProfileId?: string | null;
  } = {},
) {
  const prisma = {
    partnerProfile: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.partnerProfileId ? { id: options.partnerProfileId } : null,
        ),
    },
    clientProfile: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.clientProfileId ? { id: options.clientProfileId } : null,
        ),
    },
    order: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return { service: new OrdersService(prisma as never, {} as never), prisma };
}

describe("who may list a partner's or a client's orders", () => {
  it('lets a partner read only their own orders', async () => {
    const { service, prisma } = build({ partnerProfileId: 'pp1' });
    await service.findByPartnerForUser('pp1', {
      id: 'u',
      role: 'PARTNER',
    });
    expect(prisma.order.findMany).toHaveBeenCalled();
    await expect(
      service.findByPartnerForUser('pp-other', {
        id: 'u',
        role: 'PARTNER',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("turns away a specialist and a client from a partner's orders", async () => {
    for (const role of ['SPECIALIST', 'CLIENT']) {
      const { service, prisma } = build({ partnerProfileId: 'pp1' });
      await expect(
        service.findByPartnerForUser('pp1', { id: 'u', role: role as never }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.order.findMany).not.toHaveBeenCalled();
    }
  });

  it('lets a client read only their own orders and turns a specialist away', async () => {
    const { service } = build({ clientProfileId: 'cp1' });
    await expect(
      service.findByClientForUser('cp1', { id: 'u', role: 'CLIENT' }),
    ).resolves.toEqual([]);
    await expect(
      service.findByClientForUser('cp-other', {
        id: 'u',
        role: 'CLIENT',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.findByClientForUser('cp1', {
        id: 'u',
        role: 'SPECIALIST',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("lets platform staff read anyone's orders", async () => {
    for (const role of ['ADMIN', 'MANAGER', 'SUPPORT', 'HR', 'COUNSELOR']) {
      const { service } = build();
      await expect(
        service.findByPartnerForUser('anyone', {
          id: 's',
          role: role as never,
        }),
      ).resolves.toEqual([]);
      await expect(
        service.findByClientForUser('anyone', { id: 's', role: role as never }),
      ).resolves.toEqual([]);
    }
  });
});
