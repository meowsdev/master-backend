import { OrdersService } from './orders.service';

const placed = new Date('2026-12-05T04:00:00Z');
const orders = [
  { id: 'o1', createdAt: placed, orderStatus: 'ACCEPTED', specialistId: null },
  { id: 'o2', createdAt: placed, orderStatus: 'ACCEPTED', specialistId: null },
];

function build(queryRaw: jest.Mock) {
  const prisma = {
    specialistProfile: {
      findUnique: jest.fn().mockResolvedValue({ id: 'tp1' }),
    },
    order: { findMany: jest.fn().mockResolvedValue(orders) },
    $queryRaw: queryRaw,
  };
  return new OrdersService(prisma as never, {} as never);
}

describe('order list: when anyone last did something in each order', () => {
  it('adds lastActivityAt from the latest action', async () => {
    const messageAt = new Date('2026-12-05T09:00:00Z');
    const service = build(
      jest.fn().mockResolvedValue([{ id: 'o1', lastActivityAt: messageAt }]),
    );
    const list = await service.findAllForUser({
      id: 'u',
      role: 'SPECIALIST',
    });
    expect(
      list.map((order) => [
        order.id,
        (order as { lastActivityAt: Date }).lastActivityAt,
      ]),
    ).toEqual([
      ['o1', messageAt],
      // Nothing happened since it was placed: its placed time.
      ['o2', placed],
    ]);
  });

  it('still lists the orders when the activity query fails', async () => {
    const service = build(jest.fn().mockRejectedValue(new Error('db busy')));
    const list = await service.findAllForUser({
      id: 'u',
      role: 'SPECIALIST',
    });
    expect(list).toHaveLength(2);
    expect((list[0] as { lastActivityAt: Date }).lastActivityAt).toBe(placed);
  });
});
