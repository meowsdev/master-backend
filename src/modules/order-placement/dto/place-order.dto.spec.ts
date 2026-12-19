import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  AdminPlaceOrderDto,
  PlaceOrderDto,
  QuotationOrderDto,
} from './place-order.dto';

/**
 * The order-placement request contract, pinned.
 *
 * These DTOs are the front door of a protected flow: `master-web` posts exactly these shapes, and the global
 * pipe runs with `whitelist: true, forbidNonWhitelisted: true`, so a property that silently stops being
 * recognised turns a good order into a 400. The test exists so sharing a field between two DTOs can never
 * change what the API accepts without a test going red.
 */
const PIPE = { whitelist: true, forbidNonWhitelisted: true } as const;

const check = <T extends object>(
  cls: new () => T,
  payload: Record<string, unknown>,
) => {
  const dto = plainToInstance(cls, payload, {
    enableImplicitConversion: false,
  });
  return validateSync(dto as object, PIPE);
};

const fieldsOf = (errors: ReturnType<typeof validateSync>) =>
  errors.map((e) => e.property).sort();

const placeOrder = {
  serviceId: '11111111-1111-4111-8111-111111111111',
  quantity: 2,
  answers: [
    {
      questionId: '22222222-2222-4222-8222-222222222222',
      optionId: '33333333-3333-4333-8333-333333333333',
      count: 1,
    },
  ],
  description: 'AC is not cooling',
  districtId: 1,
  upazilaId: 10,
  addressDetail: 'House 12, Road 5',
  scheduledDate: '2027-01-20',
  timeSlot: '09:00 AM - 11:00 AM',
  imageUrls: ['https://example.test/a.jpg'],
};

const quotationOrder = {
  clientPhone: '+8801712345678',
  clientName: 'Rafi',
  mainServiceName: 'Generator',
  subServiceName: 'Generator servicing',
  description: 'Will not start',
  categoryId: '44444444-4444-4444-8444-444444444444',
  durationMin: 180,
  districtId: 1,
  upazilaId: 10,
  addressDetail: 'House 12',
  scheduledDate: '2027-01-20',
  timeSlot: '09:00 AM - 11:00 AM',
  items: [{ label: 'Compressor repair', amount: 1500 }],
  note: 'Parts may change after opening',
};

describe('order placement request contract', () => {
  it('accepts a full valid single-service order', () => {
    expect(fieldsOf(check(PlaceOrderDto, placeOrder))).toEqual([]);
  });

  it('accepts the smallest valid single-service order', () => {
    expect(
      fieldsOf(
        check(PlaceOrderDto, {
          serviceId: placeOrder.serviceId,
          scheduledDate: '2027-01-20',
        }),
      ),
    ).toEqual([]);
  });

  it('still refuses an unknown property', () => {
    expect(
      fieldsOf(check(PlaceOrderDto, { ...placeOrder, sneaky: 1 })),
    ).toEqual(['sneaky']);
  });

  it('still refuses a missing serviceId and a badly shaped date', () => {
    const { serviceId: _drop, ...rest } = placeOrder;
    expect(
      fieldsOf(check(PlaceOrderDto, { ...rest, scheduledDate: '20-01-2027' })),
    ).toEqual(['scheduledDate', 'serviceId']);
  });

  it('still checks every place field it used to', () => {
    expect(
      fieldsOf(
        check(PlaceOrderDto, {
          ...placeOrder,
          districtId: 'one',
          upazilaId: 'ten',
          addressDetail: 'x'.repeat(301),
          timeSlot: 5,
          imageUrls: [1, 2],
          description: 'x'.repeat(1001),
          quantity: 0,
        }),
      ),
    ).toEqual([
      'addressDetail',
      'description',
      'districtId',
      'imageUrls',
      'quantity',
      'timeSlot',
      'upazilaId',
    ]);
  });

  it('keeps the admin order on top of the same fields', () => {
    expect(
      fieldsOf(
        check(AdminPlaceOrderDto, {
          ...placeOrder,
          clientPhone: '+8801712345678',
        }),
      ),
    ).toEqual([]);
    expect(fieldsOf(check(AdminPlaceOrderDto, placeOrder))).toEqual([
      'clientPhone',
    ]);
  });

  it('accepts a full valid quotation order', () => {
    expect(fieldsOf(check(QuotationOrderDto, quotationOrder))).toEqual([]);
  });

  it('refuses a quotation with no price lines, and one with a bad line', () => {
    expect(
      fieldsOf(check(QuotationOrderDto, { ...quotationOrder, items: [] })),
    ).toEqual(['items']);
    expect(
      fieldsOf(
        check(QuotationOrderDto, {
          ...quotationOrder,
          items: [{ label: 'x', amount: 0 }],
        }),
      ),
    ).toEqual(['items']);
  });

  it('keeps price and the unassigned fields out of a quotation', () => {
    expect(
      fieldsOf(check(QuotationOrderDto, { ...quotationOrder, price: 2500 })),
    ).toEqual(['price']);
    expect(
      fieldsOf(
        check(QuotationOrderDto, {
          ...quotationOrder,
          unassignedStatus: 'HOLD',
        }),
      ),
    ).toEqual(['unassignedStatus']);
  });

  it('keeps the quotation note bounded', () => {
    expect(
      fieldsOf(
        check(QuotationOrderDto, { ...quotationOrder, note: 'x'.repeat(501) }),
      ),
    ).toEqual(['note']);
  });
});
