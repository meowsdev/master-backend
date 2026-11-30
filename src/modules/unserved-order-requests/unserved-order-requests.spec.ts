import { BadRequestException } from '@nestjs/common';
import {
  AREA_NOT_COVERED,
  AreaNotCoveredException,
} from '../orders/area-not-covered.exception';
import { OrderPlacementService } from '../order-placement/order-placement.service';
import { UnservedOrderRequestsService } from './unserved-order-requests.service';

const draft = {
  customerUserId: 'u1',
  createdByRole: 'CUSTOMER',
  serviceName: 'AC Repair',
  districtId: 1,
  upazilaId: 2,
  scheduledDate: '2026-12-01',
};

describe('UnservedOrderRequestsService.record', () => {
  it('saves the request and returns its id', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'r1' });
    const service = new UnservedOrderRequestsService(
      { unservedOrderRequest: { create } } as never,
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

  it('never throws when saving fails (the customer is still told the area is not covered)', async () => {
    const create = jest.fn().mockRejectedValue(new Error('db down'));
    const service = new UnservedOrderRequestsService(
      { unservedOrderRequest: { create } } as never,
      {} as never,
    );
    await expect(service.record(draft)).resolves.toBeNull();
  });
});

describe('Placing an order where no provider covers the area', () => {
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
