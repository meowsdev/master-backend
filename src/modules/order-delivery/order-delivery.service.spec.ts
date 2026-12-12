import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { OrderStatus, PaymentStatus, ServiceKind, UserRole } from '@prisma/client';
import { OrderDeliveryService } from './order-delivery.service';
import { assertDigitalCompletion } from '../order-completion/digital-completion';

const CUSTOMER = { id: 'customer-1', role: UserRole.CUSTOMER };
const PROVIDER = { id: 'provider-1', role: UserRole.PROVIDER };
const ADMIN = { id: 'admin-1', role: UserRole.ADMIN };

const digitalOrder = (over: Record<string, unknown> = {}) => ({
  id: 'order-1',
  serviceKind: ServiceKind.DIGITAL,
  orderStatus: OrderStatus.IN_PROGRESS,
  paymentStatus: PaymentStatus.UNPAID,
  dueAmount: 2000,
  customer: { userId: CUSTOMER.id },
  provider: { userId: PROVIDER.id },
  technician: null,
  ...over,
});

function makeService(order: Record<string, unknown> | null) {
  const rows = [
    {
      id: 'delivery-1',
      link: 'https://drive.google.com/file/d/abc123/view',
      note: 'সোর্স ফাইল',
      createdAt: new Date('2026-12-12T10:00:00.000Z'),
      createdById: PROVIDER.id,
    },
  ];
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(order) },
    orderDelivery: {
      findMany: jest.fn().mockResolvedValue(rows),
      create: jest.fn().mockImplementation(({ data }: { data: unknown }) => ({ id: 'new-1', ...(data as object) })),
    },
  };
  return {
    prisma,
    service: new OrderDeliveryService(prisma as never, { notifyOrder: jest.fn() } as never),
  };
}

describe('OrderDeliveryService: the customer waits for the payment', () => {
  it('hides the link from the customer while money is due', async () => {
    const { service } = makeService(digitalOrder());
    const result = await service.list('order-1', CUSTOMER);
    expect(result.isLocked).toBe(true);
    expect(result.items[0].link).toBeNull();
    // The delivery itself is still visible: the note, the time and that it arrived.
    expect(result.items[0].note).toBe('সোর্স ফাইল');
    expect(result.canAdd).toBe(false);
  });

  it('opens the link for the customer once the order is paid', async () => {
    const { service } = makeService(digitalOrder({ paymentStatus: PaymentStatus.PAID, dueAmount: 0, orderStatus: OrderStatus.COMPLETED }));
    const result = await service.list('order-1', CUSTOMER);
    expect(result.isLocked).toBe(false);
    expect(result.items[0].link).toBe('https://drive.google.com/file/d/abc123/view');
  });

  it('always shows the link to the provider working on it and to staff', async () => {
    const forProvider = await makeService(digitalOrder()).service.list('order-1', PROVIDER);
    expect(forProvider.isLocked).toBe(false);
    expect(forProvider.canAdd).toBe(true);
    const forAdmin = await makeService(digitalOrder()).service.list('order-1', ADMIN);
    expect(forAdmin.isLocked).toBe(false);
  });

  it('refuses someone who is not on the order', async () => {
    const { service } = makeService(digitalOrder());
    await expect(service.list('order-1', { id: 'stranger', role: UserRole.CUSTOMER })).rejects.toThrow(ForbiddenException);
  });
});

describe('OrderDeliveryService: only digital orders are delivered as a link', () => {
  it('refuses a Home & Field order', async () => {
    const { service } = makeService(digitalOrder({ serviceKind: ServiceKind.HOME }));
    await expect(service.list('order-1', PROVIDER)).rejects.toThrow(BadRequestException);
  });
});

describe('OrderDeliveryService.add', () => {
  it('lets the order"s provider send a link', async () => {
    const { service, prisma } = makeService(digitalOrder());
    await service.add('order-1', { link: ' https://example.com/work.zip ' }, PROVIDER);
    expect(prisma.orderDelivery.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ link: 'https://example.com/work.zip', createdById: PROVIDER.id }) }));
  });

  it('refuses the customer, and refuses a link that is not a web link', async () => {
    const { service } = makeService(digitalOrder());
    await expect(service.add('order-1', { link: 'https://example.com/work.zip' }, CUSTOMER)).rejects.toThrow(ForbiddenException);
    await expect(service.add('order-1', { link: 'work-final.zip' }, PROVIDER)).rejects.toThrow(BadRequestException);
  });

  it('refuses a delivery before the work started', async () => {
    const { service } = makeService(digitalOrder({ orderStatus: OrderStatus.PENDING }));
    await expect(service.add('order-1', { link: 'https://example.com/work.zip' }, PROVIDER)).rejects.toThrow(BadRequestException);
  });
});

describe('assertDigitalCompletion', () => {
  it('refuses cash for digital work', () => {
    expect(() => assertDigitalCompletion({ paymentMode: 'CASH', deliveryLink: 'https://example.com/a' })).toThrow(BadRequestException);
  });

  it('refuses parts / costs on digital work', () => {
    expect(() => assertDigitalCompletion({ paymentMode: 'ONLINE', deliveryLink: 'https://example.com/a', expenses: [{ amount: 500 }] })).toThrow(BadRequestException);
    expect(() => assertDigitalCompletion({ paymentMode: 'ONLINE', deliveryLink: 'https://example.com/a', expenses: [{ amount: 0 }] })).not.toThrow();
  });

  it('requires the delivery link', () => {
    expect(() => assertDigitalCompletion({ paymentMode: 'ONLINE' })).toThrow(BadRequestException);
    expect(() => assertDigitalCompletion({ paymentMode: 'ONLINE', deliveryLink: 'https://example.com/a' })).not.toThrow();
  });
});
