import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  OrderStatus,
  PaymentStatus,
  ServiceKind,
  UserRole,
} from '@prisma/client';
import { OrderDeliveryService } from './order-delivery.service';
import { assertDigitalCompletion } from '../order-completion/digital-completion';

const CLIENT = { id: 'client-1', role: UserRole.CLIENT };
const PARTNER = { id: 'partner-1', role: UserRole.PARTNER };
const ADMIN = { id: 'admin-1', role: UserRole.ADMIN };

const digitalOrder = (over: Record<string, unknown> = {}) => ({
  id: 'order-1',
  serviceKind: ServiceKind.DIGITAL,
  orderStatus: OrderStatus.IN_PROGRESS,
  paymentStatus: PaymentStatus.UNPAID,
  dueAmount: 2000,
  completedAt: null,
  revisions: [],
  client: { userId: CLIENT.id },
  partner: { userId: PARTNER.id },
  specialist: null,
  ...over,
});

function makeService(order: Record<string, unknown> | null) {
  const rows = [
    {
      id: 'delivery-1',
      link: 'https://drive.google.com/file/d/abc123/view',
      note: 'Source files',
      createdAt: new Date('2026-12-12T10:00:00.000Z'),
      createdById: PARTNER.id,
    },
  ];
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue(order),
      findMany: jest.fn().mockResolvedValue([{ id: 'order-1' }]),
    },
    serviceRevision: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    orderDelivery: {
      findMany: jest.fn().mockResolvedValue(rows),
      create: jest.fn().mockImplementation(({ data }: { data: unknown }) => ({
        id: 'new-1',
        ...(data as object),
      })),
    },
  };
  const completion = {
    requestOnlinePaymentForDelivery: jest.fn().mockResolvedValue(undefined),
    acceptDelivery: jest.fn().mockResolvedValue({ id: 'order-1' }),
  };
  return {
    prisma,
    completion,
    service: new OrderDeliveryService(
      prisma as never,
      { notifyOrder: jest.fn() } as never,
      completion as never,
    ),
  };
}

describe('OrderDeliveryService: the client waits for the payment', () => {
  it('hides the link from the client while money is due', async () => {
    const { service } = makeService(digitalOrder());
    const result = await service.list('order-1', CLIENT);
    expect(result.isLocked).toBe(true);
    expect(result.items[0].link).toBeNull();
    // The delivery itself is still visible: the note, the time and that it arrived.
    expect(result.items[0].note).toBe('Source files');
    expect(result.canAdd).toBe(false);
  });

  it('opens the link for the client once the order is paid', async () => {
    const { service } = makeService(
      digitalOrder({
        paymentStatus: PaymentStatus.PAID,
        dueAmount: 0,
        orderStatus: OrderStatus.COMPLETED,
      }),
    );
    const result = await service.list('order-1', CLIENT);
    expect(result.isLocked).toBe(false);
    expect(result.items[0].link).toBe(
      'https://drive.google.com/file/d/abc123/view',
    );
  });

  it('always shows the link to the partner working on it and to staff', async () => {
    const forPartner = await makeService(digitalOrder()).service.list(
      'order-1',
      PARTNER,
    );
    expect(forPartner.isLocked).toBe(false);
    expect(forPartner.canAdd).toBe(true);
    const forAdmin = await makeService(digitalOrder()).service.list(
      'order-1',
      ADMIN,
    );
    expect(forAdmin.isLocked).toBe(false);
  });

  it('refuses someone who is not on the order', async () => {
    const { service } = makeService(digitalOrder());
    await expect(
      service.list('order-1', { id: 'stranger', role: UserRole.CLIENT }),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('OrderDeliveryService: only digital orders are delivered as a link', () => {
  it('refuses a Home & Field order', async () => {
    const { service } = makeService(
      digitalOrder({ serviceKind: ServiceKind.HOME }),
    );
    await expect(service.list('order-1', PARTNER)).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('OrderDeliveryService.add', () => {
  it('lets the order"s partner send a link', async () => {
    const { service, prisma } = makeService(digitalOrder());
    await service.add(
      'order-1',
      { link: ' https://example.com/work.zip ' },
      PARTNER,
    );
    expect(prisma.orderDelivery.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          link: 'https://example.com/work.zip',
          createdById: PARTNER.id,
        }),
      }),
    );
  });

  it('refuses the client, and refuses a link that is not a web link', async () => {
    const { service } = makeService(digitalOrder());
    await expect(
      service.add('order-1', { link: 'https://example.com/work.zip' }, CLIENT),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.add('order-1', { link: 'work-final.zip' }, PARTNER),
    ).rejects.toThrow(BadRequestException);
  });

  it('refuses a delivery before the work started', async () => {
    const { service } = makeService(
      digitalOrder({ orderStatus: OrderStatus.PENDING }),
    );
    await expect(
      service.add('order-1', { link: 'https://example.com/work.zip' }, PARTNER),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('assertDigitalCompletion', () => {
  it('refuses cash for digital work', () => {
    expect(() =>
      assertDigitalCompletion({
        paymentMode: 'CASH',
        deliveryLink: 'https://example.com/a',
      }),
    ).toThrow(BadRequestException);
  });

  it('refuses parts / costs on digital work', () => {
    expect(() =>
      assertDigitalCompletion({
        paymentMode: 'ONLINE',
        deliveryLink: 'https://example.com/a',
        expenses: [{ amount: 500 }],
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      assertDigitalCompletion({
        paymentMode: 'ONLINE',
        deliveryLink: 'https://example.com/a',
        expenses: [{ amount: 0 }],
      }),
    ).not.toThrow();
  });

  it('requires the delivery link', () => {
    expect(() => assertDigitalCompletion({ paymentMode: 'ONLINE' })).toThrow(
      BadRequestException,
    );
    expect(() =>
      assertDigitalCompletion({
        paymentMode: 'ONLINE',
        deliveryLink: 'https://example.com/a',
      }),
    ).not.toThrow();
  });
});

/*
 * Handing the work over is the completion request on a digital order (owner, 2026-12-12): the client then pays
 * from the delivery card, and that payment completes the order through the usual path.
 */
describe('sending the work asks the client to pay', () => {
  it('the partner sends a link: the order starts waiting for the online payment', async () => {
    const { service, completion } = makeService(digitalOrder());
    await service.add(
      'order-1',
      { link: 'https://drive.google.com/file/d/abc/view' },
      PARTNER,
    );
    expect(completion.requestOnlinePaymentForDelivery).toHaveBeenCalledWith(
      'order-1',
      PARTNER,
    );
  });

  it('staff sending a link do not finish anybody’s work', async () => {
    const { service, completion } = makeService(digitalOrder());
    await service.add(
      'order-1',
      { link: 'https://drive.google.com/file/d/abc/view' },
      ADMIN,
    );
    expect(completion.requestOnlinePaymentForDelivery).not.toHaveBeenCalled();
  });

  it('a corrected file after the order closed changes nothing', async () => {
    const { service, completion } = makeService(
      digitalOrder({
        orderStatus: OrderStatus.COMPLETED,
        paymentStatus: PaymentStatus.PAID,
        dueAmount: 0,
      }),
    );
    await service.add(
      'order-1',
      { link: 'https://drive.google.com/file/d/abc/view' },
      PARTNER,
    );
    expect(completion.requestOnlinePaymentForDelivery).not.toHaveBeenCalled();
  });

  it('the link is still saved when the order cannot wait for a payment', async () => {
    const { service, prisma, completion } = makeService(digitalOrder());
    completion.requestOnlinePaymentForDelivery.mockRejectedValue(
      new Error('Already waiting for the client to pay online'),
    );
    await expect(
      service.add(
        'order-1',
        { link: 'https://drive.google.com/file/d/abc/view' },
        PARTNER,
      ),
    ).resolves.toBeDefined();
    expect(prisma.orderDelivery.create).toHaveBeenCalled();
  });
});

/* A digital order can be sent back before it is accepted; sending the redone work ends that revision. */
describe('a revision asked for before the work was accepted', () => {
  it('the redone work closes the revision and asks for the payment again', async () => {
    const { service, prisma, completion } = makeService(
      digitalOrder({
        revisions: [{ id: 'rev-1', revisionStatus: 'REQUESTED' }],
      }),
    );
    await service.add(
      'order-1',
      { link: 'https://drive.google.com/file/d/new/view' },
      PARTNER,
    );
    expect(prisma.serviceRevision.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['rev-1'] } } }),
    );
    expect(completion.requestOnlinePaymentForDelivery).toHaveBeenCalled();
  });

  it('a warranty revision (the order was already settled) is left to "Revision Done"', async () => {
    const { service, prisma, completion } = makeService(
      digitalOrder({
        completedAt: new Date('2026-12-10T10:00:00.000Z'),
        dueAmount: 0,
        paymentStatus: PaymentStatus.PAID,
        revisions: [{ id: 'rev-2', revisionStatus: 'REQUESTED' }],
      }),
    );
    await service.add(
      'order-1',
      { link: 'https://drive.google.com/file/d/fix/view' },
      PARTNER,
    );
    expect(prisma.serviceRevision.updateMany).not.toHaveBeenCalled();
    expect(completion.requestOnlinePaymentForDelivery).not.toHaveBeenCalled();
  });
});


/*
 * The client's word closes a digital order (owner, 2026-12-29). Delivered work that is already paid for used to
 * complete the moment the partner sent it, so the client had no say in it at all.
 */
describe('the client accepts the delivered work', () => {
  const delivered = {
    paymentStatus: PaymentStatus.PAID,
    dueAmount: 0,
    paymentMode: 'ONLINE',
    confirmationStatus: 'PENDING',
  };

  it('says the order is waiting for the client, and when silence counts as yes', async () => {
    const { service } = makeService(digitalOrder(delivered));
    const result = await service.list('order-1', CLIENT);
    expect(result.isAwaitingAcceptance).toBe(true);
    expect(result.canAccept).toBe(true);
    // Three days after the work was handed over.
    expect(result.autoAcceptAt).toEqual(new Date('2026-12-15T10:00:00.000Z'));
  });

  it('shows the partner that it is waiting, but no button to accept their own work', async () => {
    const { service } = makeService(digitalOrder(delivered));
    const result = await service.list('order-1', PARTNER);
    expect(result.isAwaitingAcceptance).toBe(true);
    expect(result.canAccept).toBe(false);
  });

  it('is not waiting while the job is back for a revision', async () => {
    const { service } = makeService(
      digitalOrder({
        ...delivered,
        revisions: [{ id: 'rev-1', revisionStatus: 'REQUESTED' }],
      }),
    );
    const result = await service.list('order-1', CLIENT);
    expect(result.isAwaitingAcceptance).toBe(false);
    expect(result.autoAcceptAt).toBeNull();
  });

  it('completes the order when the client accepts', async () => {
    const { service, completion } = makeService(digitalOrder(delivered));
    await service.accept('order-1', CLIENT);
    expect(completion.acceptDelivery).toHaveBeenCalledWith(
      'order-1',
      CLIENT.id,
    );
  });

  it('refuses anybody but the client: a partner cannot accept their own work', async () => {
    const { service } = makeService(digitalOrder(delivered));
    await expect(service.accept('order-1', PARTNER)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.accept('order-1', ADMIN)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('accepts by itself what nobody answered for three days', async () => {
    const { service, prisma, completion } = makeService(
      digitalOrder(delivered),
    );
    const now = new Date('2026-12-20T10:00:00.000Z');
    await expect(service.autoAcceptOldDeliveries(now)).resolves.toBe(1);
    expect(completion.acceptDelivery).toHaveBeenCalledWith('order-1', null);
    // Only orders with nothing left to pay: silence never stands in for money.
    const where = prisma.order.findMany.mock.calls[0][0].where;
    expect(where.dueAmount).toEqual({ lte: 0 });
    expect(where.deliveries.some.createdAt.lte).toEqual(
      new Date('2026-12-17T10:00:00.000Z'),
    );
  });

  it('counts none when an order changed in between', async () => {
    const { service, completion } = makeService(digitalOrder(delivered));
    completion.acceptDelivery.mockRejectedValue(new Error('already accepted'));
    await expect(
      service.autoAcceptOldDeliveries(new Date('2026-12-20T10:00:00.000Z')),
    ).resolves.toBe(0);
  });
});
