import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { OrderDispatchService } from './order-dispatch.service';
import {
  CUSTOM_SERVICE_SLUG,
  resetCustomServiceCache,
} from '../order-placement/custom-service';

const NOW = new Date('2027-01-01T00:00:00Z');
const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

interface Offer {
  partnerId: string;
  wave: number;
  status: string;
  expiresAt: Date;
  createdAt?: Date;
}

function build(
  options: {
    orderStatus?: string;
    isOnHold?: boolean;
    offers?: Offer[];
    eligible?: string[];
    location?: { districtId: number; upazilaId: number } | null;
    isCustomService?: boolean;
    roundStart?: Date;
  } = {},
) {
  const order = {
    orderStatus: options.orderStatus ?? 'PENDING',
    isOnHold: options.isOnHold ?? false,
    serviceId: 's1',
    client: { userId: 'client-user' },
    bookingDetail: options.location ?? null,
    offers: options.offers ?? [],
  };
  const tx = {
    $queryRaw: jest.fn(),
    order: {
      findUnique: jest.fn().mockResolvedValue({ ...order, totalPrice: 2000 }),
      update: jest.fn(),
    },
    // The order's service: a catalog one, or the hidden custom service an admin's typed order hangs off.
    service: {
      findUnique: jest.fn().mockResolvedValue({
        slug: options.isCustomService ? CUSTOM_SERVICE_SLUG : 'ac-servicing',
      }),
    },
    partnerProfile: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          (options.eligible ?? ['p1', 'p2', 'p3']).map((id) => ({ id })),
        ),
      findUnique: jest.fn().mockResolvedValue({ commissionRate: 15 }),
    },
    orderOffer: { createMany: jest.fn(), updateMany: jest.fn() },
    // A staff-started round (Send to a partner → Offer) is remembered by its first wave's log rows.
    activityLog: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.roundStart ? { createdAt: options.roundStart } : null,
        ),
      createMany: jest.fn(),
    },
  };
  const partnerProfile = {
    findMany: tx.partnerProfile.findMany,
    findUnique: jest.fn(),
  };
  const prisma = {
    ...tx,
    partnerProfile,
    orderOffer: {
      ...tx.orderOffer,
      findUnique: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const gateway = { publishToUser: jest.fn() };
  // Ranking off (the default): the old order, rating then completed orders.
  const ranking = {
    getSettings: jest.fn().mockResolvedValue({ isEnabled: false, weights: {} }),
    statsFor: jest.fn(),
  };
  const service = new OrderDispatchService(
    prisma as never,
    gateway,
    ranking as never,
  );
  // No Permanent partner (company employee) in the area unless a test says so; picking one is tested on its own.
  const pickEmployee = jest
    .spyOn(service, 'pickCompanyEmployee')
    .mockResolvedValue(null);
  return { service, tx, prisma, gateway, ranking, pickEmployee };
}

describe('OrderDispatchService', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    resetCustomServiceCache();
  });
  afterEach(() => jest.useRealTimers());

  describe('who is eligible', () => {
    it("offers an admin's custom order to every available partner, whatever services they have on", async () => {
      const { service, tx } = build({ isCustomService: true });
      await service.dispatchNextWave('o1');
      const where = tx.partnerProfile.findMany.mock.calls[0][0].where;
      expect(where.user).not.toHaveProperty('serviceAssignments');
      // Everything else about who may be asked stays the same.
      expect(where.user).toMatchObject({
        role: 'PARTNER',
        status: 'ACTIVE',
        isRestricted: false,
        id: { not: 'client-user' },
      });
    });

    it('asks only active partners with the skill who are free (or only held back by a negative wallet) and not the client', async () => {
      const { service, tx } = build();
      await service.dispatchNextWave('o1');
      const where = tx.partnerProfile.findMany.mock.calls[0][0].where;
      // A negative wallet still gets the offer; accepting is what waits for the due to be paid.
      expect(where.OR).toEqual([
        { isAvailable: true },
        { isBlockedForNegative: true },
      ]);
      expect(where).not.toHaveProperty('isBlockedForNegative');
      // A partner who switched their own find-me off is offered nothing new (owner, 2026-12-31).
      expect(where.isDiscoverable).toBe(true);
      expect(where.user).toMatchObject({
        role: 'PARTNER',
        status: 'ACTIVE',
        id: { not: 'client-user' },
        serviceAssignments: { some: { serviceId: 's1', isActive: true } },
      });
    });

    it('asks only verified partners, or ones from before KYC still in their grace period', async () => {
      const { service, tx } = build();
      await service.dispatchNextWave('o1');
      const where = tx.partnerProfile.findMany.mock.calls[0][0].where;
      expect(where.AND).toEqual([
        {
          partnerStatus: 'ACTIVE',
          OR: [
            { isAutoVerified: true },
            { kyc: { status: 'APPROVED' } },
            { kycGraceUntil: { gt: NOW } },
          ],
        },
      ]);
    });

    it('takes at most five partners per group', async () => {
      const { service, tx } = build();
      await service.dispatchNextWave('o1');
      expect(tx.partnerProfile.findMany.mock.calls[0][0].take).toBe(5);
    });
  });

  describe("with the admin's dispatch ranking on", () => {
    const responseOnly = {
      responseRate: 10,
      responseSpeed: 0,
      successScore: 0,
      rating: 0,
      behaviour: 0,
      level: 0,
      experience: 0,
      workload: 0,
      newcomer: 0,
    };
    const stats = (responseRate: number) => ({
      responseRate,
      avgResponseSeconds: null,
      successScore: null,
      rating: null,
      behaviour: 100,
      level: 'LEVEL_0',
      completedOrders: 10,
      activeOrders: 0,
    });

    it('scores the whole eligible pool and offers the best first', async () => {
      const { service, tx, ranking } = build({ eligible: ['p1', 'p2', 'p3'] });
      ranking.getSettings.mockResolvedValue({
        isEnabled: true,
        weights: responseOnly,
      });
      ranking.statsFor.mockResolvedValue(
        new Map([
          ['p1', stats(40)],
          ['p2', stats(70)],
          ['p3', stats(100)],
        ]),
      );
      await service.dispatchNextWave('o1');
      expect(tx.partnerProfile.findMany.mock.calls[0][0].take).toBe(200);
      const offered = tx.orderOffer.createMany.mock.calls[0][0].data.map(
        (offer: { partnerId: string }) => offer.partnerId,
      );
      expect(offered).toEqual(['p3', 'p2', 'p1']);
    });

    it('still sends the order out in the old order if ranking fails', async () => {
      const { service, tx, ranking } = build({ eligible: ['p1', 'p2'] });
      ranking.getSettings.mockResolvedValue({
        isEnabled: true,
        weights: responseOnly,
      });
      ranking.statsFor.mockRejectedValue(new Error('stats table missing'));
      await service.dispatchNextWave('o1');
      const offered = tx.orderOffer.createMany.mock.calls[0][0].data.map(
        (offer: { partnerId: string }) => offer.partnerId,
      );
      expect(offered).toEqual(['p1', 'p2']);
    });

    it('uses the old order when the settings cannot be read', async () => {
      const { service, tx, ranking } = build();
      ranking.getSettings.mockRejectedValue(new Error('no table yet'));
      await service.dispatchNextWave('o1');
      expect(tx.partnerProfile.findMany.mock.calls[0][0].take).toBe(5);
    });
  });

  describe('waves', () => {
    it('offers a new order to the first group with an expiry', async () => {
      const { service, tx } = build({
        eligible: ['p1', 'p2', 'p3', 'p4', 'p5'],
      });
      expect(await service.dispatchNextWave('o1')).toBe(5);
      const rows = tx.orderOffer.createMany.mock.calls[0][0].data;
      expect(rows).toHaveLength(5);
      expect(rows[0]).toMatchObject({
        orderId: 'o1',
        partnerId: 'p1',
        wave: 1,
        expiresAt: later(90),
      });
    });

    it('does not start another group while the first is still deciding', async () => {
      const { service, tx } = build({
        offers: [
          {
            partnerId: 'p1',
            wave: 1,
            status: 'OFFERED',
            expiresAt: later(30),
          },
        ],
      });
      expect(await service.dispatchNextWave('o1')).toBe(0);
      expect(tx.orderOffer.createMany).not.toHaveBeenCalled();
    });

    it('moves on to the next group once the first has expired, skipping partners already asked', async () => {
      const { service, tx } = build({
        offers: [
          {
            partnerId: 'p1',
            wave: 1,
            status: 'EXPIRED',
            expiresAt: later(-10),
          },
        ],
      });
      await service.dispatchNextWave('o1');
      expect(tx.partnerProfile.findMany.mock.calls[0][0].where.id).toEqual({
        notIn: ['p1'],
      });
      expect(tx.orderOffer.createMany.mock.calls[0][0].data[0].wave).toBe(2);
    });

    it('does nothing for an order that is no longer pending', async () => {
      const { service, tx } = build({ orderStatus: 'IN_PROGRESS' });
      expect(await service.dispatchNextWave('o1')).toBe(0);
      expect(tx.orderOffer.createMany).not.toHaveBeenCalled();
    });

    it("never offers staff's Hold order by itself (only staff send it to a partner)", async () => {
      const { service, tx } = build({ isOnHold: true });
      expect(await service.dispatchNextWave('o1')).toBe(0);
      expect(tx.partnerProfile.findMany).not.toHaveBeenCalled();
      expect(tx.orderOffer.createMany).not.toHaveBeenCalled();
    });

    describe("staff's Offer (a fresh round)", () => {
      const asked = [
        {
          partnerId: 'p1',
          wave: 1,
          status: 'EXPIRED',
          expiresAt: later(-500),
          createdAt: later(-600),
        },
        {
          partnerId: 'p2',
          wave: 2,
          status: 'OFFERED',
          expiresAt: later(30),
          createdAt: later(-60),
        },
      ];

      it('withdraws the open offers and asks again from the top, those asked before included', async () => {
        const { service, tx } = build({
          offers: asked,
          eligible: ['p1', 'p2', 'p3'],
        });
        expect(
          await service.dispatchNextWave('o1', undefined, undefined, {
            freshRoundBy: 'staff-1',
          }),
        ).toBe(3);
        expect(
          tx.partnerProfile.findMany.mock.calls[0][0].where.id,
        ).toBeUndefined();
        expect(tx.orderOffer.updateMany).toHaveBeenCalledWith({
          where: { orderId: 'o1', status: 'OFFERED' },
          data: { status: 'WITHDRAWN', respondedAt: NOW },
        });
        // p1 and p2 have their rows renewed; p3 is new.
        expect(tx.orderOffer.updateMany).toHaveBeenCalledWith({
          where: { orderId: 'o1', partnerId: { in: ['p1', 'p2'] } },
          data: {
            status: 'OFFERED',
            wave: 3,
            expiresAt: later(90),
            respondedAt: null,
            createdAt: NOW,
          },
        });
        expect(tx.orderOffer.createMany.mock.calls[0][0].data).toEqual([
          {
            orderId: 'o1',
            partnerId: 'p3',
            wave: 3,
            expiresAt: later(90),
            createdAt: NOW,
          },
        ]);
        expect(tx.activityLog.createMany.mock.calls[0][0].data).toHaveLength(3);
        expect(
          tx.activityLog.createMany.mock.calls[0][0].data[0],
        ).toMatchObject({
          actorId: 'staff-1',
          detail: 'WAVES',
          createdAt: NOW,
        });
      });

      it("lifts a staff Hold order's hold once someone is asked", async () => {
        const { service, tx } = build({ isOnHold: true });
        await service.dispatchNextWave('o1', undefined, undefined, {
          freshRoundBy: 'staff-1',
        });
        expect(tx.order.update).toHaveBeenCalledWith({
          where: { id: 'o1' },
          data: {
            isOnHold: false,
            holdReason: null,
            heldAt: null,
            followUpAt: null,
          },
        });
      });

      it('keeps the hold and changes nothing when nobody can be asked', async () => {
        const { service, tx } = build({ isOnHold: true, eligible: [] });
        expect(
          await service.dispatchNextWave('o1', undefined, undefined, {
            freshRoundBy: 'staff-1',
          }),
        ).toBe(0);
        expect(tx.order.update).not.toHaveBeenCalled();
        expect(tx.orderOffer.updateMany).not.toHaveBeenCalled();
      });

      it("the round's next group skips only those asked in this round", async () => {
        const roundStart = later(-100);
        const { service, tx } = build({
          roundStart,
          offers: [
            asked[0],
            { ...asked[1], status: 'EXPIRED', expiresAt: later(-1) },
          ],
        });
        await service.dispatchNextWave('o1');
        expect(tx.partnerProfile.findMany.mock.calls[0][0].where.id).toEqual({
          notIn: ['p2'],
        });
      });
    });

    it('leaves held orders out of the next-group sweep', async () => {
      const { service, prisma } = build();
      (prisma as unknown as { order: { findMany: jest.Mock } }).order.findMany =
        jest.fn().mockResolvedValue([]);
      await service.advanceExpiredWaves();
      expect(
        (prisma as unknown as { order: { findMany: jest.Mock } }).order
          .findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            orderStatus: 'PENDING',
            isOnHold: false,
          }),
        }),
      );
    });

    it('offers nothing when no eligible partner is left', async () => {
      const { service, tx } = build({ eligible: [] });
      expect(await service.dispatchNextWave('o1')).toBe(0);
      expect(tx.orderOffer.createMany).not.toHaveBeenCalled();
    });
  });

  describe('accepting', () => {
    it('needs a live offer', async () => {
      const { service, prisma } = build();
      prisma.orderOffer.findUnique.mockResolvedValue({
        id: 'x',
        status: 'OFFERED',
        expiresAt: later(10),
      });
      await expect(service.assertLiveOffer('o1', 'p1')).resolves.toBe('x');
      prisma.orderOffer.findUnique.mockResolvedValue({
        id: 'x',
        status: 'OFFERED',
        expiresAt: later(-1),
      });
      await expect(service.assertLiveOffer('o1', 'p1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      prisma.orderOffer.findUnique.mockResolvedValue(null);
      await expect(service.assertLiveOffer('o1', 'p1')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('accepts the winner and withdraws everyone else', async () => {
      const { service, tx } = build();
      await service.closeOffersAfterAcceptance(tx as never, 'o1', 'p2');
      expect(tx.orderOffer.updateMany).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: { orderId: 'o1', partnerId: 'p2' },
          data: expect.objectContaining({ status: 'ACCEPTED' }),
        }),
      );
      expect(tx.orderOffer.updateMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: {
            orderId: 'o1',
            partnerId: { not: 'p2' },
            status: 'OFFERED',
          },
          data: expect.objectContaining({ status: 'WITHDRAWN' }),
        }),
      );
    });

    it("puts the order on the accepting partner's own commission percent", async () => {
      const { service, tx } = build();
      await service.closeOffersAfterAcceptance(tx as never, 'o1', 'p2');
      expect(tx.partnerProfile.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'p2' } }),
      );
      expect(tx.order.update).toHaveBeenCalledWith({
        where: { id: 'o1' },
        data: { commissionRate: 15, adminCommission: 300 },
      });
    });
  });

  describe('declining', () => {
    it('only a partner can decline', async () => {
      const { service } = build();
      await expect(
        service.declineOffer('o1', { id: 'u', role: 'CLIENT' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('declines only their own offer and asks the next group when it was the last open one', async () => {
      const { service, prisma, tx } = build({ eligible: ['p9'] });
      prisma.partnerProfile.findUnique.mockResolvedValue({ id: 'p1' });
      prisma.orderOffer.updateMany.mockResolvedValue({ count: 1 });
      prisma.orderOffer.count.mockResolvedValue(0);
      await service.declineOffer('o1', { id: 'u', role: 'PARTNER' });
      expect(prisma.orderOffer.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { orderId: 'o1', partnerId: 'p1', status: 'OFFERED' },
          data: expect.objectContaining({ status: 'DECLINED' }),
        }),
      );
      expect(tx.orderOffer.createMany).toHaveBeenCalled();
    });

    it('keeps the order with the others when some offers are still open', async () => {
      const { service, prisma, tx } = build();
      prisma.partnerProfile.findUnique.mockResolvedValue({ id: 'p1' });
      prisma.orderOffer.updateMany.mockResolvedValue({ count: 1 });
      prisma.orderOffer.count.mockResolvedValue(3);
      await service.declineOffer('o1', { id: 'u', role: 'PARTNER' });
      expect(tx.orderOffer.createMany).not.toHaveBeenCalled();
    });

    it('refuses when there is no open offer to decline', async () => {
      const { service, prisma } = build();
      prisma.partnerProfile.findUnique.mockResolvedValue({ id: 'p1' });
      prisma.orderOffer.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.declineOffer('o1', { id: 'u', role: 'PARTNER' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('where the work is done', () => {
    const location = { districtId: 7, upazilaId: 70 };

    it("asks the partners of the order's upazila first", async () => {
      const { service, tx } = build({ location });
      await service.dispatchNextWave('o1');
      expect(
        tx.partnerProfile.findMany.mock.calls[0][0].where.serviceAreas,
      ).toEqual({ some: { upazilaId: 70 } });
    });

    it('widens to the district only when nobody in the upazila is left', async () => {
      const { service, tx } = build({ location });
      tx.partnerProfile.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'p9' }]);
      expect(await service.dispatchNextWave('o1')).toBe(1);
      expect(
        tx.partnerProfile.findMany.mock.calls[1][0].where.serviceAreas,
      ).toEqual({ some: { districtId: 7 } });
    });

    it('offers nothing when no partner covers the upazila or the district', async () => {
      const { service, tx } = build({ location });
      tx.partnerProfile.findMany.mockResolvedValue([]);
      expect(await service.dispatchNextWave('o1')).toBe(0);
    });

    it('lets the caller hand the location over before the booking details exist', async () => {
      const { service, tx } = build({ location: null });
      await service.dispatchNextWave('o1', location);
      expect(
        tx.partnerProfile.findMany.mock.calls[0][0].where.serviceAreas,
      ).toEqual({ some: { upazilaId: 70 } });
    });

    it('skips the area check for an order that has no location', async () => {
      const { service, tx } = build({ location: null });
      await service.dispatchNextWave('o1');
      expect(
        tx.partnerProfile.findMany.mock.calls[0][0].where.serviceAreas,
      ).toBeUndefined();
    });

    it("tells each offered partner's app about the order", async () => {
      const { service, prisma, gateway } = build({ location });
      prisma.order.findUnique = jest
        .fn()
        .mockResolvedValueOnce({
          orderStatus: 'PENDING',
          serviceId: 's1',
          client: { userId: 'c' },
          bookingDetail: location,
          offers: [],
        })
        .mockResolvedValueOnce({
          referenceCode: 'ORD-1',
          service: { name: 'AC Repair' },
        });
      prisma.partnerProfile.findMany = jest
        .fn()
        .mockResolvedValue([{ userId: 'u1' }, { userId: 'u2' }]);
      await service.dispatchNextWave('o1');
      expect(gateway.publishToUser).toHaveBeenCalledWith(
        'u1',
        'orderOffer',
        expect.objectContaining({ orderId: 'o1', serviceName: 'AC Repair' }),
      );
      expect(gateway.publishToUser).toHaveBeenCalledTimes(2);
    });
  });

  describe('Permanent partners (company employees; owner, 2026-12-09)', () => {
    const location = { districtId: 7, upazilaId: 70 };

    it('gives the order straight to the employee of the upazila: running at once, no offers made', async () => {
      const { service, tx, pickEmployee, gateway, prisma } = build({
        location,
      });
      pickEmployee.mockResolvedValue('emp1');
      // The same mock serves the order's load in the transaction, its commission, then the notice.
      prisma.order.findUnique = jest
        .fn()
        .mockResolvedValueOnce({
          orderStatus: 'PENDING',
          serviceId: 's1',
          client: { userId: 'c' },
          bookingDetail: location,
          offers: [],
        })
        .mockResolvedValueOnce({ totalPrice: 2000 })
        .mockResolvedValue({ referenceCode: 'ORD-1', service: { name: 'AC' } });
      prisma.partnerProfile.findUnique.mockResolvedValue({
        userId: 'emp-user',
      });
      expect(await service.dispatchNextWave('o1')).toBe(1);
      expect(tx.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'o1' },
          data: expect.objectContaining({
            partnerId: 'emp1',
            orderStatus: 'IN_PROGRESS',
          }),
        }),
      );
      expect(tx.orderOffer.createMany).not.toHaveBeenCalled();
      expect(gateway.publishToUser).toHaveBeenCalledWith(
        'emp-user',
        'orderAssigned',
        expect.objectContaining({ orderId: 'o1' }),
      );
    });

    it('never offers an order to an employee in the waves', async () => {
      const { service, tx } = build({ location });
      await service.dispatchNextWave('o1');
      expect(
        tx.partnerProfile.findMany.mock.calls[0][0].where.isCompanyEmployee,
      ).toBe(false);
    });

    it('picks only employees of the order upazila, and the one with the fewest running orders', async () => {
      const service = new OrderDispatchService(
        {} as never,
        {} as never,
        {} as never,
      );
      const findMany = jest.fn().mockResolvedValue([
        { id: 'busy', _count: { orders: 3 } },
        { id: 'free', _count: { orders: 1 } },
        { id: 'also-free', _count: { orders: 1 } },
      ]);
      const client = {
        partnerProfile: { findMany },
        service: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ slug: CUSTOM_SERVICE_SLUG }),
        },
      };
      expect(
        await service.pickCompanyEmployee(
          { serviceId: 's1', location },
          client as never,
        ),
      ).toBe('free');
      const where = findMany.mock.calls[0][0].where;
      expect(where.isCompanyEmployee).toBe(true);
      expect(where.serviceAreas).toEqual({ some: { upazilaId: 70 } });
    });

    it('gives nothing without a place: an employee works only inside their own upazilas', async () => {
      const service = new OrderDispatchService(
        {} as never,
        {} as never,
        {} as never,
      );
      expect(
        await service.pickCompanyEmployee(
          { serviceId: 's1', location: null },
          {} as never,
        ),
      ).toBeNull();
    });
  });
});
