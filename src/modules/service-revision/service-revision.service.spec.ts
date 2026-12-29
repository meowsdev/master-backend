import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { ServiceRevisionService } from './service-revision.service';
import { REVISION_WINDOW_DAYS, revisionDeadline } from './revision-window';
import type { Actor } from '../../common/actor';

const NOW = new Date('2026-11-22T10:00:00.000Z');
const daysAgo = (days: number) =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

function build(
  order: Partial<{
    orderStatus: string;
    completedAt: Date | null;
    revisions: Array<{ revisionStatus: string }>;
  }> = {},
  reopenedCount = 1,
) {
  const found = {
    id: 'o1',
    serviceKind: 'HOME',
    orderStatus: 'COMPLETED',
    completedAt: daysAgo(2),
    client: { userId: 'u-client' },
    revisions: [],
    paymentMode: null,
    confirmationStatus: 'PENDING',
    _count: { deliveries: 0 },
    ...order,
  };
  const tx = {
    order: {
      updateMany: jest.fn().mockResolvedValue({ count: reopenedCount }),
    },
    serviceRevision: {
      create: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve({ id: 'r1', ...data }),
        ),
    },
  };
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(found),
      // Taking the waiting payment back now clears the settlement columns on the order itself.
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    serviceRevision: {
      create: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve({ id: 'r2', ...data }),
        ),
    },
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  return { service: new ServiceRevisionService(prisma as never), tx, prisma };
}

const request = { orderId: 'o1', issueDescription: '  AC is leaking again  ' };
const client: Actor = { id: 'u-client', role: 'CLIENT' };

describe('ServiceRevisionService.create (7-day warranty)', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterEach(() => jest.useRealTimers());

  it('lets the client send a completed order back within 7 days, reopening it for the partner', async () => {
    const { service, tx } = build();
    const revision = await service.create(request, client);
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', orderStatus: 'COMPLETED' },
      data: {
        orderStatus: 'IN_PROGRESS',
        isOnHold: false,
        holdReason: null,
        heldAt: null,
      },
    });
    expect(revision).toMatchObject({
      issueDescription: 'AC is leaking again',
      revisionStatus: 'REQUESTED',
      warrantyExpiresAt: revisionDeadline({ completedAt: daysAgo(2) }),
    });
  });

  it('lets an admin request it too', async () => {
    const { service } = build();
    await expect(
      service.create(request, { id: 'u-admin', role: 'ADMIN' }),
    ).resolves.toBeDefined();
  });

  it('turns away the partner, other staff and other clients', async () => {
    const others: Actor[] = [
      { id: 'u-partner', role: 'PARTNER' },
      { id: 'u-manager', role: 'MANAGER' },
      { id: 'u-other', role: 'CLIENT' },
    ];
    for (const actor of others) {
      const { service } = build();
      await expect(service.create(request, actor)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
  });

  it(`refuses once the ${REVISION_WINDOW_DAYS}-day warranty has ended`, async () => {
    const { service } = build({
      completedAt: daysAgo(REVISION_WINDOW_DAYS + 0.01),
    });
    await expect(service.create(request, client)).rejects.toThrow(
      '7-day service warranty',
    );
  });

  it('refuses an order that is not completed, or was never completed', async () => {
    await expect(
      build({ orderStatus: 'IN_PROGRESS' }).service.create(request, client),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build({ completedAt: null }).service.create(request, client),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('opens only one revision at a time', async () => {
    await expect(
      build({ revisions: [{ revisionStatus: 'REQUESTED' }] }).service.create(
        request,
        client,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    // Two taps at once: the second finds the order already reopened.
    await expect(
      build({}, 0).service.create(request, client),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

/*
 * Digital work is handed over before it is paid for, so the client may send it back before accepting it
 * (owner, 2026-12-12). The order keeps running and the payment it was waiting for is taken back.
 */
describe('ServiceRevisionService.create (digital work, before it is accepted)', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterEach(() => jest.useRealTimers());

  const delivered = {
    serviceKind: 'DIGITAL',
    orderStatus: 'IN_PROGRESS',
    completedAt: null,
    _count: { deliveries: 1 },
    paymentMode: 'ONLINE',
    confirmationStatus: 'PENDING',
  };

  it('opens the revision without touching the order, and takes the payment request back', async () => {
    const { service, tx, prisma } = build(delivered);
    const revision = await service.create(request, client);
    expect(revision).toMatchObject({
      issueDescription: 'AC is leaking again',
      revisionStatus: 'REQUESTED',
    });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentMode: null,
          paymentCreatedAt: null,
        }),
      }),
    );
  });

  it('a digital order with nothing delivered yet is refused, as before', async () => {
    const { service } = build({
      ...delivered,
      _count: { deliveries: 0 },
    } as never);
    await expect(service.create(request, client)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('a Home & Field order that is still running is refused, as before', async () => {
    const { service } = build({
      orderStatus: 'IN_PROGRESS',
      completedAt: null,
    });
    await expect(service.create(request, client)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

/* The free revisions a digital order is sold with (owner, 2026-12-29). */
describe('ServiceRevisionService free revisions', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterEach(() => jest.useRealTimers());

  const delivered = {
    serviceKind: 'DIGITAL',
    orderStatus: 'IN_PROGRESS',
    completedAt: null,
    _count: { deliveries: 1 },
    paymentMode: 'ONLINE',
    confirmationStatus: 'PENDING',
  };
  // A round of the deliver -> send back loop: no warranty date, so it counts against the allowance.
  const round = { revisionStatus: 'COMPLETED', warrantyExpiresAt: null };

  it('allows the third round and refuses the fourth, with the default of 3', async () => {
    const third = build({ ...delivered, revisions: [round, round] });
    await expect(third.service.create(request, client)).resolves.toMatchObject({
      revisionStatus: 'REQUESTED',
    });

    const fourth = build({
      ...delivered,
      revisions: [round, round, round],
    });
    await expect(fourth.service.create(request, client)).rejects.toThrow(
      /All 3 free revisions/,
    );
  });

  it("follows the order's own number when the option sold more of them", async () => {
    const { service } = build({
      ...delivered,
      revisionAllowance: 6,
      revisions: [round, round, round],
    } as never);
    await expect(service.create(request, client)).resolves.toMatchObject({
      revisionStatus: 'REQUESTED',
    });
  });

  it('does not count the 7-day warranty against the allowance', async () => {
    const warranty = {
      revisionStatus: 'COMPLETED',
      warrantyExpiresAt: NOW,
    };
    const { service } = build({
      ...delivered,
      revisions: [warranty, warranty, warranty, round],
    });
    await expect(service.create(request, client)).resolves.toMatchObject({
      revisionStatus: 'REQUESTED',
    });
  });

  it("raises one order's allowance, and never lowers it", async () => {
    const { service, prisma } = build();
    const order = { id: 'o1', serviceKind: 'DIGITAL', revisionAllowance: null };
    const orders = prisma.order as typeof prisma.order & {
      update: jest.Mock;
    };
    orders.findUnique = jest.fn().mockResolvedValue(order);
    orders.update = jest
      .fn()
      .mockResolvedValue({ id: 'o1', revisionAllowance: 5 });

    await expect(service.setAllowance('o1', 5, 'agreed')).resolves.toEqual({
      id: 'o1',
      revisionAllowance: 5,
    });
    expect(orders.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { revisionAllowance: 5 } }),
    );

    await expect(service.setAllowance('o1', 2, 'agreed')).rejects.toThrow(
      /already includes 3/,
    );
  });

  it('refuses to count revisions on a Home & Field order', async () => {
    const { service, prisma } = build();
    prisma.order.findUnique = jest.fn().mockResolvedValue({
      id: 'o1',
      serviceKind: 'HOME',
      revisionAllowance: null,
    });
    await expect(
      service.setAllowance('o1', 5, 'agreed'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
