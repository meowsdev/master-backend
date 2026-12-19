import { BadRequestException } from '@nestjs/common';
import { QuotationOrderDto } from './dto/place-order.dto';
import { OrderPlacementService } from './order-placement.service';

jest.mock('../catalog/catalog-custom', () => ({
  ensureCategoryCustomService: jest
    .fn()
    .mockResolvedValue('custom-service-of-category'),
}));
jest.mock('./custom-service', () => ({
  ...jest.requireActual('./custom-service'),
  ensureCustomService: jest.fn().mockResolvedValue('hidden-custom-service'),
}));

const origin = { createdByRole: 'ADMIN', createdById: 'admin-1' } as const;

/** A 60-day deadline, as the office would type it. */
const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const baseDto = {
  clientPhone: '+8801712345678',
  mainServiceName: 'Software',
  subServiceName: 'Custom',
  description: '- Login page\n- Shopping cart',
  scheduledDate: inDays(60),
  items: [{ label: 'Digital work', amount: 50000 }],
} as unknown as QuotationOrderDto;

function build(kind: 'HOME' | 'DIGITAL') {
  const created: Record<string, unknown>[] = [];
  const prisma = {
    serviceCategory: {
      findFirst: jest.fn().mockResolvedValue({ id: 'cat-1', kind }),
    },
    user: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'u1', role: 'CLIENT', status: 'ACTIVE' }),
    },
    clientProfile: {
      findUnique: jest.fn().mockResolvedValue({ id: 'c1' }),
      upsert: jest.fn().mockResolvedValue({ id: 'c1' }),
    },
    orderItem: { create: jest.fn((args) => args) },
    orderBookingDetail: {
      create: jest.fn((args) => {
        created.push(args.data as Record<string, unknown>);
        return args;
      }),
    },
    orderQuote: { create: jest.fn((args) => args) },
    order: { delete: jest.fn() },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const locations = { isValidLocation: jest.fn().mockReturnValue(true) };
  const service = new OrderPlacementService(
    prisma as never,
    {} as never,
    locations as never,
    {} as never,
  );
  /*
   * The two private steps these tests stand in for. Named through one typed view of the service rather than
   * `service as never`, which left jest.spyOn with no return type to check the mock against (the mocks compiled
   * only by accident, and stopped compiling at all under a stricter check).
   */
  const internals = service as unknown as {
    resolveClientForAdmin: (phone: string, name?: string) => Promise<string>;
    createOrder: (...args: unknown[]) => Promise<{ id: string }>;
  };
  jest.spyOn(internals, 'resolveClientForAdmin').mockResolvedValue('c1');
  jest.spyOn(internals, 'createOrder').mockResolvedValue({ id: 'order-1' });
  return { service, prisma, locations, created };
}

describe('placeQuotationOrder: a digital quotation has no place and no visit window', () => {
  it('stores a digital quotation as an online job, with the deadline as its date', async () => {
    const { service, prisma, locations, created } = build('DIGITAL');
    await service.placeQuotationOrder(
      { ...baseDto, categoryId: 'cat-1' },
      origin,
    );
    // No district / upazila is asked for, so none is checked.
    expect(locations.isValidLocation).not.toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(created[0]).toEqual(
      expect.objectContaining({
        districtId: 0,
        upazilaId: 0,
        addressDetail: 'Online',
        timeSlot: '',
      }),
    );
  });
});

describe('placeCustomOrderForClient: a digital order has no place either', () => {
  const customDto = {
    clientPhone: '+8801712345678',
    mainServiceName: 'Software',
    subServiceName: 'Custom',
    description: 'An e-commerce site',
    categoryId: 'cat-1',
    scheduledDate: inDays(30),
  } as never;

  it('stores a digital custom order as an online job, with the deadline and no visit window', async () => {
    const { service, locations, created } = build('DIGITAL');
    await service.placeCustomOrderForClient(customDto, origin);
    expect(locations.isValidLocation).not.toHaveBeenCalled();
    expect(created[0]).toEqual(
      expect.objectContaining({
        districtId: 0,
        upazilaId: 0,
        addressDetail: 'Online',
        timeSlot: '',
      }),
    );
  });

  it('still refuses a Home & Field custom order with no place', async () => {
    const { service } = build('HOME');
    await expect(
      service.placeCustomOrderForClient(customDto, origin),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('placeQuotationOrder: Home & Field is unchanged', () => {
  it('still refuses a quotation without a valid district and upazila', async () => {
    const { service, locations } = build('HOME');
    locations.isValidLocation.mockReturnValue(false);
    await expect(
      service.placeQuotationOrder({ ...baseDto, categoryId: 'cat-1' }, origin),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('still refuses a quotation without a time slot', async () => {
    const { service } = build('HOME');
    await expect(
      service.placeQuotationOrder(
        {
          ...baseDto,
          districtId: 1,
          upazilaId: 2,
          addressDetail: 'House 1',
        },
        origin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
