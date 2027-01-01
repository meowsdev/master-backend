import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ServiceKind, UserRole, UserStatus } from '@prisma/client';
import { OrderPlacementService } from './order-placement.service';

/*
 * A client picking their own partner (owner, 2027-01-01). Picking must never get a partner past a rule that
 * dispatch would have applied, so the refusals are checked here: the same list, plus the two things the pick
 * itself means -- their partner side is open, and they work in this main service.
 *
 * A DIGITAL category keeps the test to the point: there is no address to resolve before the partner is read.
 */
const TOMORROW = new Date(Date.now() + 36 * 3600_000)
  .toISOString()
  .slice(0, 10);

type PartnerRow = Record<string, unknown> | null;

function build(partner: PartnerRow) {
  const prisma = {
    serviceCategory: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'cat-1',
        name: 'Logo',
        kind: ServiceKind.DIGITAL,
      }),
    },
    partnerProfile: { findUnique: jest.fn().mockResolvedValue(partner) },
    platformSetting: {
      findUnique: jest.fn().mockResolvedValue({ partnerDueLimit: 2400 }),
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

/** Everything in order: an open partner side, digital work, nothing owed, one skill in this category. */
const ok = {
  id: 'p1',
  kind: ServiceKind.DIGITAL,
  partnerStatus: UserStatus.ACTIVE,
  isAvailable: true,
  isBlockedForNegative: false,
  walletBalance: 0,
  isCompanyEmployee: false,
  dueLimit: null,
  user: {
    id: 'u-p',
    status: UserStatus.ACTIVE,
    isRestricted: false,
    serviceAssignments: [{ id: 'sa1' }],
  },
};

const place = async (service: OrderPlacementService) =>
  service.placeClientCustomOrder(
    {
      categoryId: 'cat-1',
      description: 'Need a logo for my shop',
      scheduledDate: TOMORROW,
      partnerUserId: 'u-p',
    },
    { id: 'u-c', role: 'CLIENT' },
  );

describe('a client picking their own partner', () => {
  it('refuses a partner who does not exist', async () => {
    const { service } = build(null);
    await expect(place(service)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a partner whose partner side is closed', async () => {
    const { service } = build({ ...ok, partnerStatus: UserStatus.BANNED });
    await expect(place(service)).rejects.toThrow('not taking orders');
  });

  it('refuses a partner of the other kind of work', async () => {
    const { service } = build({ ...ok, kind: ServiceKind.HOME });
    await expect(place(service)).rejects.toThrow('this kind of work');
  });

  it('refuses a partner who does not work in this main service', async () => {
    const { service } = build({
      ...ok,
      user: { ...ok.user, serviceAssignments: [] },
    });
    await expect(place(service)).rejects.toThrow('Does not offer this service');
  });

  it('refuses a partner at their due limit, as dispatch would', async () => {
    const { service } = build({ ...ok, walletBalance: -2400 });
    await expect(place(service)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a banned account, and asks the skill against the category', async () => {
    const { service, prisma } = build({
      ...ok,
      user: { ...ok.user, status: UserStatus.BANNED },
    });
    await expect(place(service)).rejects.toThrow('Banned');
    expect(prisma.partnerProfile.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u-p' } }),
    );
  });
});

/*
 * A cart, where the bar is higher: dispatch only ever offers a cart order to partners who do **every**
 * sub-service in it, so a client picking one cannot get around that either.
 */
describe('a cart a client picked a partner for', () => {
  const variant = (id: string, serviceId: string) => ({
    id,
    name: id,
    price: 500,
    priceUnit: 'FIXED',
    durationMin: null,
    freeRevisions: null,
    serviceId,
    service: { name: serviceId },
  });

  /** What the partner was looked up with, so the test can read which skills were asked for. */
  let asked: unknown;

  function buildCart(assignments: { id: string }[]) {
    const prisma = {
      serviceVariant: {
        findMany: jest
          .fn()
          .mockResolvedValue([variant('v1', 'svc-1'), variant('v2', 'svc-2')]),
      },
      serviceCategory: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ kind: ServiceKind.DIGITAL, questions: [] }),
      },
      partnerProfile: {
        findUnique: jest.fn((args: unknown) => {
          asked = args;
          return Promise.resolve({
            ...ok,
            user: { ...ok.user, serviceAssignments: assignments },
          });
        }),
      },
      platformSetting: {
        findUnique: jest.fn().mockResolvedValue({ partnerDueLimit: 2400 }),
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

  const placeCart = (service: OrderPlacementService) =>
    service.placeCartOrder(
      {
        categoryId: 'cat-1',
        items: [{ variantId: 'v1' }, { variantId: 'v2' }],
        scheduledDate: TOMORROW,
        partnerUserId: 'u-p',
      },
      { id: 'u-c', role: UserRole.CLIENT },
    );

  it('refuses a partner who does only half of it', async () => {
    const { service } = buildCart([{ id: 'sa1' }]);
    await expect(placeCart(service)).rejects.toThrow(
      'does not offer everything',
    );
  });

  it('asks their skills against the cart, not the category', async () => {
    const { service } = buildCart([{ id: 'sa1' }]);
    await expect(placeCart(service)).rejects.toThrow(BadRequestException);
    const lookup = asked as {
      select: {
        user: {
          select: {
            serviceAssignments: {
              where: { service: { id?: { in: string[] } } };
            };
          };
        };
      };
    };
    expect(
      lookup.select.user.select.serviceAssignments.where.service.id,
    ).toEqual({
      in: ['svc-1', 'svc-2'],
    });
  });
});
