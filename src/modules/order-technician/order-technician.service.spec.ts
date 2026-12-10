import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { OrderTechnicianService } from './order-technician.service';

const order = {
  id: 'o1',
  providerId: 'pp1',
  technicianId: null,
  orderStatus: 'ACCEPTED',
  provider: { userId: 'provider-user' },
  customer: { userId: 'customer-user' },
};
const ownTechnician = {
  id: 't1',
  providerAgencyId: 'pp1',
  user: { id: 'tech-user', status: 'ACTIVE', role: 'TECHNICIAN' },
};

function build(
  options: { order?: Partial<typeof order> | null; technician?: unknown } = {},
) {
  const prisma = {
    order: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.order === null ? null : { ...order, ...options.order },
        ),
      update: jest.fn(),
    },
    technicianProfile: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.technician === undefined ? ownTechnician : options.technician,
        ),
      findMany: jest.fn().mockResolvedValue([
        {
          id: 't1',
          user: {
            id: 'tech-user',
            name: 'Karim',
            username: null,
            profilePhoto: null,
            status: 'ACTIVE',
            role: 'TECHNICIAN',
          },
          _count: { orders: 2 },
        },
      ]),
    },
  };
  const events = { publishToUser: jest.fn() };
  return {
    service: new OrderTechnicianService(prisma as never, events),
    prisma,
    events,
  };
}

describe('OrderTechnicianService tells the technicians at once', () => {
  const people = [
    { id: 't1', userId: 'tech-1-user' },
    { id: 't2', userId: 'tech-2-user' },
  ];

  it('sends jobAssigned to the technician put on the order', async () => {
    const { service, prisma, events } = build();
    prisma.technicianProfile.findMany.mockResolvedValue(people);
    prisma.order.findUnique.mockResolvedValueOnce(order).mockResolvedValueOnce({
      referenceCode: 'A94K2B',
      service: { name: 'AC Servicing' },
    });
    await service.setTechnician(owner, 'o1', 't1');
    expect(events.publishToUser).toHaveBeenCalledTimes(1);
    expect(events.publishToUser).toHaveBeenCalledWith(
      'tech-1-user',
      'jobAssigned',
      { orderId: 'o1', referenceCode: 'A94K2B', serviceName: 'AC Servicing' },
    );
  });

  it('tells the replaced technician the job was taken off them', async () => {
    const { service, prisma, events } = build({
      order: { technicianId: 't1' } as never,
      technician: { ...ownTechnician, id: 't2' },
    });
    prisma.technicianProfile.findMany.mockResolvedValue(people);
    await service.setTechnician(owner, 'o1', 't2');
    expect(events.publishToUser).toHaveBeenCalledWith(
      'tech-2-user',
      'jobAssigned',
      expect.anything(),
    );
    expect(events.publishToUser).toHaveBeenCalledWith(
      'tech-1-user',
      'jobUnassigned',
      expect.anything(),
    );
  });

  it('sends nothing when the same technician is saved again', async () => {
    const { service, events } = build({
      order: { technicianId: 't1' } as never,
    });
    await service.setTechnician(owner, 'o1', 't1');
    expect(events.publishToUser).not.toHaveBeenCalled();
  });

  it('never fails the change when the notice cannot be sent', async () => {
    const { service, prisma, events } = build();
    prisma.technicianProfile.findMany.mockResolvedValue(people);
    events.publishToUser.mockImplementation(() => {
      throw new Error('socket down');
    });
    await expect(service.setTechnician(owner, 'o1', 't1')).resolves.toEqual({
      orderId: 'o1',
      technicianId: 't1',
    });
  });
});

const owner = { id: 'provider-user', role: 'PROVIDER' as never };
const otherProvider = { id: 'someone-else', role: 'PROVIDER' as never };
const admin = { id: 'admin-1', role: 'ADMIN' as never };

describe('OrderTechnicianService.setTechnician', () => {
  it('lets the provider of the order put their own technician on it', async () => {
    const { service, prisma } = build();
    await service.setTechnician(owner, 'o1', 't1');
    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { technicianId: 't1' },
    });
  });

  it('lets an admin do the same, and take the technician off with null', async () => {
    const { service, prisma } = build({
      order: { technicianId: 't1' } as never,
    });
    await service.setTechnician(admin, 'o1', null);
    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { technicianId: null },
    });
  });

  it('turns away another provider, a customer and a technician', async () => {
    for (const actor of [
      otherProvider,
      { id: 'c', role: 'CUSTOMER' as never },
      { id: 't', role: 'TECHNICIAN' as never },
    ]) {
      const { service, prisma } = build();
      await expect(
        service.setTechnician(actor, 'o1', 't1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    }
  });

  it('never puts a technician of another provider on the order', async () => {
    const { service, prisma } = build({
      technician: { ...ownTechnician, providerAgencyId: 'pp-other' },
    });
    await expect(
      service.setTechnician(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it("refuses the technician who is this order's own customer, and one on another account side", async () => {
    const own = build({
      technician: {
        ...ownTechnician,
        user: { ...ownTechnician.user, id: 'customer-user' },
      },
    });
    await expect(
      own.service.setTechnician(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    const away = build({
      technician: {
        ...ownTechnician,
        user: { ...ownTechnician.user, role: 'CUSTOMER' },
      },
    });
    await expect(
      away.service.setTechnician(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a blocked technician', async () => {
    const { service } = build({
      technician: {
        ...ownTechnician,
        user: { ...ownTechnician.user, status: 'SUSPENDED' },
      },
    });
    await expect(
      service.setTechnician(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('only works while the order is accepted or in progress', async () => {
    for (const orderStatus of ['PENDING', 'COMPLETED', 'CANCELLED']) {
      const { service, prisma } = build({ order: { orderStatus } });
      await expect(
        service.setTechnician(owner, 'o1', 't1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    }
  });

  it('answers 404 for a missing order or technician', async () => {
    await expect(
      build({ order: null }).service.setTechnician(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      build({ technician: null }).service.setTechnician(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('OrderTechnicianService.listForOrder', () => {
  it("lists only the technicians of the order's own provider, with their running jobs", async () => {
    const { service, prisma } = build({
      order: { technicianId: 't1' } as never,
    });
    const result = await service.listForOrder(owner, 'o1');
    expect(prisma.technicianProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { providerAgencyId: 'pp1' } }),
    );
    expect(result).toMatchObject({
      currentTechnicianId: 't1',
      technicians: [{ id: 't1', name: 'Karim', activeJobs: 2, isActive: true }],
    });
  });

  it('is closed to a provider who does not own the order', async () => {
    await expect(
      build().service.listForOrder(otherProvider, 'o1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
