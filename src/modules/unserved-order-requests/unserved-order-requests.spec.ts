import { BadRequestException } from '@nestjs/common';
import {
  AREA_NOT_COVERED,
  AreaNotCoveredException,
} from '../orders/area-not-covered.exception';
import { OrderPlacementService } from '../order-placement/order-placement.service';
import { UnservedOrderRequestsService } from './unserved-order-requests.service';

const draft = {
  clientUserId: 'u1',
  createdByRole: 'CLIENT',
  serviceName: 'AC Repair',
  districtId: 1,
  upazilaId: 2,
  scheduledDate: '2026-12-01',
};

/** A database whose transaction runs on the same mock; `existing` is an OPEN request findFirst returns. */
function recordDb(create: jest.Mock, existing: { id: string } | null = null) {
  const db = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    unservedOrderRequest: {
      create,
      findFirst: jest.fn().mockResolvedValue(existing),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  return {
    ...db,
    $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)),
  };
}

describe('UnservedOrderRequestsService.record', () => {
  it('saves the request and returns its id', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'r1' });
    const service = new UnservedOrderRequestsService(
      recordDb(create) as never,
      {} as never,
    );
    await expect(service.record(draft)).resolves.toBe('r1');
    const saved = (
      create.mock.calls[0] as [
        { data: { scheduledDate: Date; lines: unknown[] } },
      ]
    )[0].data;
    expect(saved.scheduledDate.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(saved.lines).toEqual([]);
  });

  it('never throws when saving fails (the client is still told the area is not covered)', async () => {
    const create = jest.fn().mockRejectedValue(new Error('db down'));
    const service = new UnservedOrderRequestsService(
      recordDb(create) as never,
      {} as never,
    );
    await expect(service.record(draft)).resolves.toBeNull();
  });

  it('the same client, service and area again while OPEN: the same request, updated, no copy', async () => {
    const create = jest.fn();
    const db = recordDb(create, { id: 'r1' });
    const service = new UnservedOrderRequestsService(db as never, {} as never);
    await expect(
      service.record({ ...draft, serviceId: 's1', description: 'newer' }),
    ).resolves.toBe('r1');
    expect(create).not.toHaveBeenCalled();
    expect(db.unservedOrderRequest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          clientUserId: 'u1',
          status: 'OPEN',
          districtId: 1,
          upazilaId: 2,
          serviceId: 's1',
        },
      }),
    );
    expect(db.unservedOrderRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: expect.objectContaining({ description: 'newer' }),
      }),
    );
  });

  it('a custom request (no service id) matches by its name; anything else is a new request', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'r2' });
    const db = recordDb(create, null);
    const service = new UnservedOrderRequestsService(db as never, {} as never);
    await expect(service.record(draft)).resolves.toBe('r2');
    expect(db.unservedOrderRequest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          serviceId: null,
          serviceName: 'AC Repair',
        }),
      }),
    );
  });
});

describe('Placing an order where no partner covers the area', () => {
  type CreateOrder = (
    create: () => Promise<unknown>,
    makeDraft: () => typeof draft,
  ) => Promise<unknown>;
  const setup = (recordedId: string | null) => {
    const record = jest.fn().mockResolvedValue(recordedId);
    const service = new OrderPlacementService(
      {} as never,
      {} as never,
      {} as never,
      { record } as never,
    );
    const createOrder = (
      service as unknown as { createOrder: CreateOrder }
    ).createOrder.bind(service) as CreateOrder;
    return { createOrder, record };
  };

  it('keeps the request and still refuses with a 400 the app can recognise', async () => {
    const { createOrder, record } = setup('r1');
    const error = (await createOrder(
      () => Promise.reject(new AreaNotCoveredException()),
      () => draft,
    ).catch((caught: unknown) => caught)) as AreaNotCoveredException;
    expect(record).toHaveBeenCalledWith(draft);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      code: AREA_NOT_COVERED,
      requestId: 'r1',
    });
  });

  it('records nothing for any other failure', async () => {
    const { createOrder, record } = setup('r1');
    await expect(
      createOrder(
        () => Promise.reject(new BadRequestException('other')),
        () => draft,
      ),
    ).rejects.toThrow('other');
    expect(record).not.toHaveBeenCalled();
  });

  it('returns the order when it is placed', async () => {
    const { createOrder, record } = setup('r1');
    await expect(
      createOrder(
        () => Promise.resolve({ id: 'o1' }),
        () => draft,
      ),
    ).resolves.toEqual({ id: 'o1' });
    expect(record).not.toHaveBeenCalled();
  });
});
