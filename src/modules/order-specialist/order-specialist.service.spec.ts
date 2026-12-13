import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { OrderSpecialistService } from './order-specialist.service';

const order = {
  id: 'o1',
  partnerId: 'pp1',
  specialistId: null,
  orderStatus: 'ACCEPTED',
  partner: { userId: 'partner-user' },
  client: { userId: 'client-user' },
};
const ownSpecialist = {
  id: 't1',
  partnerAgencyId: 'pp1',
  user: { id: 'tech-user', status: 'ACTIVE', role: 'SPECIALIST' },
};

function build(
  options: { order?: Partial<typeof order> | null; specialist?: unknown } = {},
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
    specialistProfile: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.specialist === undefined ? ownSpecialist : options.specialist,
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
            role: 'SPECIALIST',
          },
          _count: { orders: 2 },
        },
      ]),
    },
  };
  const events = { publishToUser: jest.fn() };
  return {
    service: new OrderSpecialistService(prisma as never, events),
    prisma,
    events,
  };
}

describe('OrderSpecialistService tells the specialists at once', () => {
  const people = [
    { id: 't1', userId: 'tech-1-user' },
    { id: 't2', userId: 'tech-2-user' },
  ];

  it('sends jobAssigned to the specialist put on the order', async () => {
    const { service, prisma, events } = build();
    prisma.specialistProfile.findMany.mockResolvedValue(people);
    prisma.order.findUnique.mockResolvedValueOnce(order).mockResolvedValueOnce({
      referenceCode: 'A94K2B',
      service: { name: 'AC Servicing' },
    });
    await service.setSpecialist(owner, 'o1', 't1');
    expect(events.publishToUser).toHaveBeenCalledTimes(1);
    expect(events.publishToUser).toHaveBeenCalledWith(
      'tech-1-user',
      'jobAssigned',
      { orderId: 'o1', referenceCode: 'A94K2B', serviceName: 'AC Servicing' },
    );
  });

  it('tells the replaced specialist the job was taken off them', async () => {
    const { service, prisma, events } = build({
      order: { specialistId: 't1' } as never,
      specialist: { ...ownSpecialist, id: 't2' },
    });
    prisma.specialistProfile.findMany.mockResolvedValue(people);
    await service.setSpecialist(owner, 'o1', 't2');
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

  it('sends nothing when the same specialist is saved again', async () => {
    const { service, events } = build({
      order: { specialistId: 't1' } as never,
    });
    await service.setSpecialist(owner, 'o1', 't1');
    expect(events.publishToUser).not.toHaveBeenCalled();
  });

  it('never fails the change when the notice cannot be sent', async () => {
    const { service, prisma, events } = build();
    prisma.specialistProfile.findMany.mockResolvedValue(people);
    events.publishToUser.mockImplementation(() => {
      throw new Error('socket down');
    });
    await expect(service.setSpecialist(owner, 'o1', 't1')).resolves.toEqual({
      orderId: 'o1',
      specialistId: 't1',
    });
  });
});

const owner = { id: 'partner-user', role: 'PARTNER' as never };
const otherPartner = { id: 'someone-else', role: 'PARTNER' as never };
const admin = { id: 'admin-1', role: 'ADMIN' as never };

describe('OrderSpecialistService.setSpecialist', () => {
  it('lets the partner of the order put their own specialist on it', async () => {
    const { service, prisma } = build();
    await service.setSpecialist(owner, 'o1', 't1');
    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { specialistId: 't1' },
    });
  });

  it('lets an admin do the same, and take the specialist off with null', async () => {
    const { service, prisma } = build({
      order: { specialistId: 't1' } as never,
    });
    await service.setSpecialist(admin, 'o1', null);
    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: 'o1' },
      data: { specialistId: null },
    });
  });

  it('turns away another partner, a client and a specialist', async () => {
    for (const actor of [
      otherPartner,
      { id: 'c', role: 'CLIENT' as never },
      { id: 't', role: 'SPECIALIST' as never },
    ]) {
      const { service, prisma } = build();
      await expect(
        service.setSpecialist(actor, 'o1', 't1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    }
  });

  it('never puts a specialist of another partner on the order', async () => {
    const { service, prisma } = build({
      specialist: { ...ownSpecialist, partnerAgencyId: 'pp-other' },
    });
    await expect(
      service.setSpecialist(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it("refuses the specialist who is this order's own client, and one on another account side", async () => {
    const own = build({
      specialist: {
        ...ownSpecialist,
        user: { ...ownSpecialist.user, id: 'client-user' },
      },
    });
    await expect(
      own.service.setSpecialist(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    const away = build({
      specialist: {
        ...ownSpecialist,
        user: { ...ownSpecialist.user, role: 'CLIENT' },
      },
    });
    await expect(
      away.service.setSpecialist(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a blocked specialist', async () => {
    const { service } = build({
      specialist: {
        ...ownSpecialist,
        user: { ...ownSpecialist.user, status: 'SUSPENDED' },
      },
    });
    await expect(
      service.setSpecialist(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('only works while the order is accepted or in progress', async () => {
    for (const orderStatus of ['PENDING', 'COMPLETED', 'CANCELLED']) {
      const { service, prisma } = build({ order: { orderStatus } });
      await expect(
        service.setSpecialist(owner, 'o1', 't1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    }
  });

  it('answers 404 for a missing order or specialist', async () => {
    await expect(
      build({ order: null }).service.setSpecialist(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      build({ specialist: null }).service.setSpecialist(owner, 'o1', 't1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('OrderSpecialistService.listForOrder', () => {
  it("lists only the specialists of the order's own partner, with their running jobs", async () => {
    const { service, prisma } = build({
      order: { specialistId: 't1' } as never,
    });
    const result = await service.listForOrder(owner, 'o1');
    expect(prisma.specialistProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { partnerAgencyId: 'pp1' } }),
    );
    expect(result).toMatchObject({
      currentSpecialistId: 't1',
      specialists: [{ id: 't1', name: 'Karim', activeJobs: 2, isActive: true }],
    });
  });

  it('is closed to a partner who does not own the order', async () => {
    await expect(
      build().service.listForOrder(otherPartner, 'o1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
