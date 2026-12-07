import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import {
  setCounselorPermissionsCache,
  toCounselorPermissions,
} from '../auth/counselor-permissions';
import {
  COUNSELOR_ORDER_EVENT,
  OrderCounselorService,
} from './order-counselor.service';

type Order = { id: string; referenceCode: string; counselorId: string | null };

function setup(opts: {
  counselors: string[];
  running?: Record<string, number>;
  orders?: Order[];
  activeIds?: string[];
}) {
  const orders = new Map((opts.orders ?? []).map((o) => [o.id, { ...o }]));
  const logs: unknown[] = [];
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    order: {
      findUnique: jest.fn(({ where }) =>
        Promise.resolve(orders.get(where.id) ?? null),
      ),
      findMany: jest.fn(() =>
        Promise.resolve(
          [...orders.values()].filter((o) => o.counselorId === null),
        ),
      ),
      groupBy: jest.fn(() =>
        Promise.resolve(
          Object.entries(opts.running ?? {}).map(([counselorId, n]) => ({
            counselorId,
            _count: { _all: n },
          })),
        ),
      ),
      updateMany: jest.fn(({ where, data }) => {
        const o = orders.get(where.id);
        if (!o || o.counselorId !== where.counselorId)
          return Promise.resolve({ count: 0 });
        o.counselorId = data.counselorId;
        return Promise.resolve({ count: 1 });
      }),
    },
    user: {
      findMany: jest.fn(() =>
        Promise.resolve(opts.counselors.map((id) => ({ id }))),
      ),
      findFirst: jest.fn(({ where }) =>
        Promise.resolve(
          (opts.activeIds ?? opts.counselors).includes(where.id)
            ? { id: where.id }
            : null,
        ),
      ),
    },
    orderCounselorLog: {
      create: jest.fn(
        (args) => (logs.push(args.data), Promise.resolve(args.data)),
      ),
    },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const events = { publishToUser: jest.fn() };
  const service = new OrderCounselorService(prisma as never, events);
  return { service, orders, logs, events };
}

describe('OrderCounselorService', () => {
  afterEach(() => setCounselorPermissionsCache(toCounselorPermissions({})));

  it('gives a new order to the counselor with the fewest running orders and alerts them', async () => {
    const { service, orders, events } = setup({
      counselors: ['a', 'b'],
      running: { a: 5, b: 2 },
      orders: [{ id: 'o1', referenceCode: 'R1', counselorId: null }],
    });
    await service.assignNewOrder('o1');
    expect(orders.get('o1')?.counselorId).toBe('b');
    expect(events.publishToUser).toHaveBeenCalledWith(
      'b',
      COUNSELOR_ORDER_EVENT,
      expect.objectContaining({ orderId: 'o1', kind: 'AUTO' }),
    );
  });

  it('keeps an order with the counselor who made it', async () => {
    const { service, orders, logs } = setup({
      counselors: ['a', 'b'],
      running: { a: 9, b: 0 },
      orders: [{ id: 'o1', referenceCode: 'R1', counselorId: null }],
    });
    await service.assignNewOrder('o1', 'a');
    expect(orders.get('o1')?.counselorId).toBe('a');
    expect(logs[0]).toEqual(expect.objectContaining({ kind: 'OWN' }));
  });

  it('never throws while placing an order, even when the database fails', async () => {
    const { service } = setup({ counselors: ['a'] });
    (
      service as unknown as { prisma: { $transaction: jest.Mock } }
    ).prisma.$transaction.mockRejectedValueOnce(new Error('down'));
    await expect(service.assignNewOrder('o1')).resolves.toBeUndefined();
  });

  it('leaves the order without a counselor when none can take orders', async () => {
    const { service, orders } = setup({
      counselors: [],
      orders: [{ id: 'o1', referenceCode: 'R1', counselorId: null }],
    });
    await service.assignNewOrder('o1');
    expect(orders.get('o1')?.counselorId).toBeNull();
  });

  it('shares old running orders out evenly, recounting after each one', async () => {
    const list = Array.from({ length: 6 }, (_, i) => ({
      id: `o${i}`,
      referenceCode: `R${i}`,
      counselorId: null,
    }));
    const { service, orders } = setup({
      counselors: ['a', 'b', 'c'],
      running: { a: 2 },
      orders: list,
    });
    expect(await service.sweep()).toBe(6);
    const count = (id: string) =>
      [...orders.values()].filter((o) => o.counselorId === id).length;
    // a starts with 2 running; b and c catch up first, then all three share: 8 in all, so 3 / 3 / 2.
    const loads = [count('a') + 2, count('b'), count('c')];
    expect(loads.reduce((x, y) => x + y, 0)).toBe(8);
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(1);
  });

  it('lets admin and manager hand over; a counselor only with the switch on', async () => {
    const make = () =>
      setup({
        counselors: ['a', 'b'],
        orders: [{ id: 'o1', referenceCode: 'R1', counselorId: 'a' }],
      });
    await expect(
      make().service.handover('o1', 'b', { id: 'x', role: UserRole.SUPPORT }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      make().service.handover('o1', 'b', { id: 'x', role: UserRole.COUNSELOR }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    setCounselorPermissionsCache(
      toCounselorPermissions({ canHandoverOrders: true }),
    );
    const { service, orders, events } = make();
    await service.handover(
      'o1',
      'b',
      { id: 'a', role: UserRole.COUNSELOR },
      'leave',
    );
    expect(orders.get('o1')?.counselorId).toBe('b');
    expect(events.publishToUser).toHaveBeenCalledWith(
      'a',
      COUNSELOR_ORDER_EVENT,
      expect.objectContaining({ removed: true }),
    );
    await expect(
      make().service.handover('o1', 'b', { id: 'm', role: UserRole.MANAGER }),
    ).resolves.toEqual({ orderId: 'o1', counselorId: 'b' });
  });

  it('refuses a handover to someone who is not an active counselor', async () => {
    const { service } = setup({
      counselors: ['a'],
      activeIds: ['a'],
      orders: [{ id: 'o1', referenceCode: 'R1', counselorId: 'a' }],
    });
    await expect(
      service.handover('o1', 'zzz', { id: 'x', role: UserRole.ADMIN }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
