import { OrderStatus } from '@prisma/client';
import { of } from 'rxjs';
import {
  buildAssigneeLabels,
  buildAssignmentCard,
  buildOrderPeople,
  isOrderAccepted,
  OrderViewInterceptor,
} from './order-view';

describe('buildAssigneeLabels', () => {
  const partner = { companyName: 'SmartCool', user: { username: 'khaled15' } };

  it('shows the specialist first and keeps the company beside it', () => {
    expect(
      buildAssigneeLabels({
        specialist: { user: { username: 'hamid115' } },
        partner,
      }),
    ).toEqual({
      specialist: '@hamid115',
      partner: 'SmartCool',
      primary: '@hamid115',
      partnerUsername: '@khaled15',
      partnerName: 'SmartCool',
    });
  });

  it('without a specialist the company name leads', () => {
    expect(buildAssigneeLabels({ specialist: null, partner }).primary).toBe(
      'SmartCool',
    );
  });

  it('uses the partner username when there is no company', () => {
    expect(
      buildAssigneeLabels({
        partner: { companyName: null, user: { username: 'khaled15' } },
      }).primary,
    ).toBe('@khaled15');
  });

  it("shows the partner's username and company name", () => {
    const labels = buildAssigneeLabels({
      partner: {
        companyName: 'Master',
        user: { name: 'Manik Khan', username: 'manik05' },
      },
    });
    expect([labels.partnerUsername, labels.partnerName]).toEqual([
      '@manik05',
      'Master',
    ]);
  });

  it("falls back to the partner's own name when there is no company", () => {
    const labels = buildAssigneeLabels({
      partner: {
        companyName: '  ',
        user: { name: 'Manik Khan', username: 'manik05' },
      },
    });
    expect(labels.partnerName).toBe('Manik Khan');
  });

  it('hides every name until the order is accepted', () => {
    const labels = buildAssigneeLabels(
      { specialist: { user: { username: 'hamid115' } }, partner },
      false,
    );
    expect(labels).toEqual({
      specialist: null,
      partner: null,
      primary: null,
      partnerUsername: null,
      partnerName: null,
    });
  });

  it('counts an order as accepted by status or by its accepted time', () => {
    expect(isOrderAccepted({ orderStatus: OrderStatus.PENDING })).toBe(false);
    expect(isOrderAccepted({ orderStatus: OrderStatus.CANCELLED })).toBe(false);
    expect(
      isOrderAccepted({
        orderStatus: OrderStatus.CANCELLED,
        acceptedAt: new Date(),
      }),
    ).toBe(true);
    expect(isOrderAccepted({ orderStatus: OrderStatus.IN_PROGRESS })).toBe(
      true,
    );
  });

  it('is empty when nobody is assigned', () => {
    expect(buildAssigneeLabels({})).toEqual({
      specialist: null,
      partner: null,
      primary: null,
      partnerUsername: null,
      partnerName: null,
    });
  });
});

describe('buildAssignmentCard', () => {
  const partner = {
    companyName: 'Master',
    user: {
      id: 'u-prov',
      name: 'Partner',
      username: 'prov',
      profilePhoto: 'p.jpg',
      addresses: [{ addressText: 'Gala Bazar, Tangail' }],
    },
  };
  const specialist = {
    user: {
      id: 'u-tech',
      name: 'Manik Khan',
      username: 'manik05',
      profilePhoto: 't.jpg',
    },
  };

  it('is hidden while the order is still pending', () => {
    expect(
      buildAssignmentCard({
        orderStatus: OrderStatus.PENDING,
        specialist,
        partner,
      }),
    ).toBeNull();
  });

  it('shows the specialist with the partner workshop and shop name once accepted', () => {
    expect(
      buildAssignmentCard({
        orderStatus: OrderStatus.ACCEPTED,
        specialist,
        partner,
      }),
    ).toEqual({
      role: 'SPECIALIST',
      name: 'Manik Khan',
      photoUrl: 't.jpg',
      workshopAddress: 'Gala Bazar, Tangail',
      shopName: 'Master',
      partner: { userId: 'u-prov', name: 'Partner' },
      specialist: { userId: 'u-tech', name: 'Manik Khan' },
    });
  });

  it('stays on an order cancelled after a partner took it', () => {
    expect(
      buildAssignmentCard({
        orderStatus: OrderStatus.CANCELLED,
        acceptedAt: new Date(),
        partner,
      }),
    ).toMatchObject({ partner: { userId: 'u-prov' } });
  });

  it('is not shown on an order cancelled before anyone took it', () => {
    expect(
      buildAssignmentCard({
        orderStatus: OrderStatus.CANCELLED,
        acceptedAt: null,
        partner,
      }),
    ).toBeNull();
  });

  it('falls back to the partner when no specialist is assigned', () => {
    const card = buildAssignmentCard({
      orderStatus: OrderStatus.ACCEPTED,
      partner,
    });
    expect(card).toMatchObject({
      role: 'PARTNER',
      name: 'Partner',
      photoUrl: 'p.jpg',
    });
  });

  it('never exposes phone numbers', () => {
    const card = buildAssignmentCard({
      orderStatus: OrderStatus.ACCEPTED,
      specialist,
      partner,
    });
    expect(JSON.stringify(card)).not.toMatch(/mobile|phone/i);
  });
});

describe("OrderViewInterceptor: an admin's custom order", () => {
  const run = (order: object) =>
    new Promise<Record<string, unknown>>((resolve) => {
      new OrderViewInterceptor()
        .intercept({} as never, { handle: () => of(order) } as never)
        .subscribe((value) => resolve(value as Record<string, unknown>));
    });

  it('shows the main service and sub-service the admin typed instead of the hidden service', async () => {
    const view = await run({
      referenceCode: 'A1',
      service: {
        name: 'Custom service',
        category: { name: 'Custom (admin orders)', iconUrl: null },
      },
      bookingDetail: {
        customServiceName: 'Generator',
        subServiceName: 'Generator servicing',
      },
    });
    expect(view.isCustomService).toBe(true);
    expect(view.service).toMatchObject({
      name: 'Generator servicing',
      category: { name: 'Generator', iconUrl: null },
    });
  });

  it('leaves a catalog order as it is', async () => {
    const view = await run({
      referenceCode: 'A2',
      service: { name: 'AC wash', category: { name: 'AC' } },
      bookingDetail: { customServiceName: null },
    });
    expect(view.isCustomService).toBe(false);
    expect(view.service).toEqual({ name: 'AC wash', category: { name: 'AC' } });
  });
});

describe("OrderViewInterceptor: a hold's follow-up time", () => {
  const held = {
    referenceCode: 'A1',
    orderStatus: 'IN_PROGRESS',
    isOnHold: true,
    followUpAt: new Date('2026-12-10T05:00:00Z'),
    followUpByWorker: true,
    statusRequests: [
      { id: 'r1', onHold: true, followUpAt: new Date('2026-12-10T05:00:00Z') },
    ],
  };
  const view = (role: string) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({ user: { id: 'u', role } }),
        }),
      };
      new OrderViewInterceptor()
        .intercept(context as never, { handle: () => of(held) } as never)
        .subscribe((value) => resolve(value as Record<string, unknown>));
    });

  it('goes to staff and the partner, never the client', async () => {
    expect((await view('COUNSELOR')).followUpAt).toEqual(held.followUpAt);
    const partner = await view('PARTNER');
    expect(partner.followUpAt).toEqual(held.followUpAt);
    expect(partner.followUpByWorker).toBeUndefined();
    const client = await view('CLIENT');
    expect(client.followUpAt).toBeUndefined();
    expect(
      (client.statusRequests as Array<Record<string, unknown>>)[0].followUpAt,
    ).toBeUndefined();
  });
});

describe("OrderViewInterceptor: an unverified client's phone number", () => {
  const order = (isVerified: boolean | null) => ({
    referenceCode: 'A1',
    orderStatus: 'ACCEPTED',
    client: {
      user: { id: 'cust', isVerified, mobileNumber: '+8801712344585' },
    },
    partner: { user: { id: 'prov' } },
    specialist: { user: { id: 'tech' } },
  });
  const view = (
    body: object,
    user?: { id: string; role: string },
  ): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      const context = {
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
      };
      new OrderViewInterceptor()
        .intercept(context as never, { handle: () => of(body) } as never)
        .subscribe((value) => resolve(value as Record<string, unknown>));
    });

  it('goes to the partner and the specialist on the order', async () => {
    for (const worker of [
      { id: 'prov', role: 'PARTNER' },
      { id: 'tech', role: 'SPECIALIST' },
    ]) {
      expect((await view(order(false), worker)).clientPhoneForWorker).toBe(
        '+8801712344585',
      );
    }
  });

  it('is withheld once the client has verified their number', async () => {
    expect(
      (await view(order(true), { id: 'prov', role: 'PARTNER' }))
        .clientPhoneForWorker,
    ).toBeNull();
  });

  it('is withheld from a partner who is not on this order, and from the client', async () => {
    for (const other of [
      { id: 'someone-else', role: 'PARTNER' },
      { id: 'cust', role: 'CLIENT' },
      undefined,
    ]) {
      expect((await view(order(false), other)).clientPhoneForWorker).toBeNull();
    }
  });

  it('is withheld while the order is only offered (nobody has accepted)', async () => {
    const offered = {
      ...order(false),
      orderStatus: 'PENDING',
      acceptedAt: null,
    };
    expect(
      (await view(offered, { id: 'prov', role: 'PARTNER' }))
        .clientPhoneForWorker,
    ).toBeNull();
  });
});

describe('buildOrderPeople: the avatar row', () => {
  const order = {
    client: { user: { id: 'cust', name: 'Rafi', profilePhoto: 'c.jpg' } },
    partner: { companyName: 'Super Fix', user: { id: 'prov', name: 'Manik' } },
    specialist: { user: { id: 'tech', name: 'Hamid', profilePhoto: 't.jpg' } },
    counselor: { id: 'coun', name: 'Nadia', profilePhoto: 'n.jpg' },
    createdBy: {
      id: 'adm',
      name: 'Owner',
      role: 'ADMIN',
      profilePhoto: 'a.jpg',
    },
  };

  it('gives staff everyone, the partner by their company name', () => {
    const people = buildOrderPeople(order, { id: 'adm', role: 'ADMIN' });
    expect(people).toEqual([
      { userId: 'cust', role: 'CLIENT', name: 'Rafi', photoUrl: 'c.jpg' },
      { userId: 'prov', role: 'PARTNER', name: 'Super Fix', photoUrl: null },
      { userId: 'tech', role: 'SPECIALIST', name: 'Hamid', photoUrl: 't.jpg' },
      { userId: 'coun', role: 'COUNSELOR', name: 'Nadia', photoUrl: 'n.jpg' },
      { userId: 'adm', role: 'ADMIN', name: 'Owner', photoUrl: 'a.jpg' },
    ]);
  });

  it('gives the order’s partner and specialist the counselor too', () => {
    for (const viewer of [
      { id: 'prov', role: 'PARTNER' },
      { id: 'tech', role: 'SPECIALIST' },
    ]) {
      expect(
        buildOrderPeople(order, viewer).map((person) => person.role),
      ).toContain('COUNSELOR');
    }
  });

  it('never gives the office people to the client, or to a partner who is not on the order', () => {
    for (const viewer of [
      { id: 'cust', role: 'CLIENT' },
      { id: 'other', role: 'PARTNER' },
      undefined,
    ]) {
      expect(
        buildOrderPeople(order, viewer).map((person) => person.role),
      ).toEqual(['CLIENT', 'PARTNER', 'SPECIALIST']);
    }
  });

  it('leaves out an office creator who is already the counselor, and a specialist nobody assigned', () => {
    const people = buildOrderPeople(
      {
        ...order,
        specialist: null,
        createdBy: { id: 'coun', name: 'Nadia', role: 'COUNSELOR' },
      },
      { id: 'adm', role: 'ADMIN' },
    );
    expect(people.map((person) => person.role)).toEqual([
      'CLIENT',
      'PARTNER',
      'COUNSELOR',
    ]);
  });
});
