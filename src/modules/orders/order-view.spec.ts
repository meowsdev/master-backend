import { OrderStatus } from '@prisma/client';
import { of } from 'rxjs';
import { buildAssigneeLabels, buildAssignmentCard, buildOrderPeople, isOrderAccepted, OrderViewInterceptor } from './order-view';

describe('buildAssigneeLabels', () => {
  const provider = { companyName: 'SmartCool', user: { username: 'khaled15' } };

  it('shows the technician first and keeps the company beside it', () => {
    expect(buildAssigneeLabels({ technician: { user: { username: 'hamid115' } }, provider })).toEqual({
      technician: '@hamid115',
      provider: 'SmartCool',
      primary: '@hamid115',
      providerUsername: '@khaled15',
      providerName: 'SmartCool',
    });
  });

  it('without a technician the company name leads', () => {
    expect(buildAssigneeLabels({ technician: null, provider }).primary).toBe('SmartCool');
  });

  it('uses the provider username when there is no company', () => {
    expect(buildAssigneeLabels({ provider: { companyName: null, user: { username: 'khaled15' } } }).primary).toBe('@khaled15');
  });

  it("shows the provider's username and company name", () => {
    const labels = buildAssigneeLabels({ provider: { companyName: 'Master', user: { name: 'Manik Khan', username: 'manik05' } } });
    expect([labels.providerUsername, labels.providerName]).toEqual(['@manik05', 'Master']);
  });

  it("falls back to the provider's own name when there is no company", () => {
    const labels = buildAssigneeLabels({ provider: { companyName: '  ', user: { name: 'Manik Khan', username: 'manik05' } } });
    expect(labels.providerName).toBe('Manik Khan');
  });

  it('hides every name until the order is accepted', () => {
    const labels = buildAssigneeLabels({ technician: { user: { username: 'hamid115' } }, provider }, false);
    expect(labels).toEqual({ technician: null, provider: null, primary: null, providerUsername: null, providerName: null });
  });

  it('counts an order as accepted by status or by its accepted time', () => {
    expect(isOrderAccepted({ orderStatus: OrderStatus.PENDING })).toBe(false);
    expect(isOrderAccepted({ orderStatus: OrderStatus.CANCELLED })).toBe(false);
    expect(isOrderAccepted({ orderStatus: OrderStatus.CANCELLED, acceptedAt: new Date() })).toBe(true);
    expect(isOrderAccepted({ orderStatus: OrderStatus.IN_PROGRESS })).toBe(true);
  });

  it('is empty when nobody is assigned', () => {
    expect(buildAssigneeLabels({})).toEqual({ technician: null, provider: null, primary: null, providerUsername: null, providerName: null });
  });
});

describe('buildAssignmentCard', () => {
  const provider = {
    companyName: 'Master',
    user: { id: 'u-prov', name: 'Provider', username: 'prov', profilePhoto: 'p.jpg', addresses: [{ addressText: 'Gala Bazar, Tangail' }] },
  };
  const technician = { user: { id: 'u-tech', name: 'Manik Khan', username: 'manik05', profilePhoto: 't.jpg' } };

  it('is hidden while the order is still pending', () => {
    expect(buildAssignmentCard({ orderStatus: OrderStatus.PENDING, technician, provider })).toBeNull();
  });

  it('shows the technician with the provider workshop and shop name once accepted', () => {
    expect(buildAssignmentCard({ orderStatus: OrderStatus.ACCEPTED, technician, provider })).toEqual({
      role: 'TECHNICIAN',
      name: 'Manik Khan',
      photoUrl: 't.jpg',
      workshopAddress: 'Gala Bazar, Tangail',
      shopName: 'Master',
      provider: { userId: 'u-prov', name: 'Provider' },
      technician: { userId: 'u-tech', name: 'Manik Khan' },
    });
  });

  it('stays on an order cancelled after a provider took it', () => {
    expect(buildAssignmentCard({ orderStatus: OrderStatus.CANCELLED, acceptedAt: new Date(), provider })).toMatchObject({ provider: { userId: 'u-prov' } });
  });

  it('is not shown on an order cancelled before anyone took it', () => {
    expect(buildAssignmentCard({ orderStatus: OrderStatus.CANCELLED, acceptedAt: null, provider })).toBeNull();
  });

  it('falls back to the provider when no technician is assigned', () => {
    const card = buildAssignmentCard({ orderStatus: OrderStatus.ACCEPTED, provider });
    expect(card).toMatchObject({ role: 'PROVIDER', name: 'Provider', photoUrl: 'p.jpg' });
  });

  it('never exposes phone numbers', () => {
    const card = buildAssignmentCard({ orderStatus: OrderStatus.ACCEPTED, technician, provider });
    expect(JSON.stringify(card)).not.toMatch(/mobile|phone/i);
  });
});

describe("OrderViewInterceptor: an admin's custom order", () => {
  const run = (order: object) =>
    new Promise<Record<string, unknown>>((resolve) => {
      new OrderViewInterceptor().intercept({} as never, { handle: () => of(order) } as never).subscribe((value) => resolve(value as Record<string, unknown>));
    });

  it('shows the main service and sub-service the admin typed instead of the hidden service', async () => {
    const view = await run({
      referenceCode: 'A1',
      service: { name: 'Custom service', category: { name: 'Custom (admin orders)', iconUrl: null } },
      bookingDetail: { customServiceName: 'Generator', subServiceName: 'Generator servicing' },
    });
    expect(view.isCustomService).toBe(true);
    expect(view.service).toMatchObject({ name: 'Generator servicing', category: { name: 'Generator', iconUrl: null } });
  });

  it('leaves a catalog order as it is', async () => {
    const view = await run({ referenceCode: 'A2', service: { name: 'AC wash', category: { name: 'AC' } }, bookingDetail: { customServiceName: null } });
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
    statusRequests: [{ id: 'r1', onHold: true, followUpAt: new Date('2026-12-10T05:00:00Z') }],
  };
  const view = (role: string) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const context = { switchToHttp: () => ({ getRequest: () => ({ user: { id: 'u', role } }) }) };
      new OrderViewInterceptor().intercept(context as never, { handle: () => of(held) } as never).subscribe((value) => resolve(value as Record<string, unknown>));
    });

  it('goes to staff and the provider, never the customer', async () => {
    expect((await view('COUNSELOR')).followUpAt).toEqual(held.followUpAt);
    const provider = await view('PROVIDER');
    expect(provider.followUpAt).toEqual(held.followUpAt);
    expect(provider.followUpByWorker).toBeUndefined();
    const customer = await view('CUSTOMER');
    expect(customer.followUpAt).toBeUndefined();
    expect((customer.statusRequests as Array<Record<string, unknown>>)[0].followUpAt).toBeUndefined();
  });
});

describe("OrderViewInterceptor: an unverified customer's phone number", () => {
  const order = (isVerified: boolean | null) => ({
    referenceCode: 'A1',
    orderStatus: 'ACCEPTED',
    customer: {
      user: { id: 'cust', isVerified, mobileNumber: '+8801712344585' },
    },
    provider: { user: { id: 'prov' } },
    technician: { user: { id: 'tech' } },
  });
  const view = (
    body: object,
    user?: { id: string; role: string },
  ): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      const context = { switchToHttp: () => ({ getRequest: () => ({ user }) }) };
      new OrderViewInterceptor()
        .intercept(context as never, { handle: () => of(body) } as never)
        .subscribe((value) => resolve(value as Record<string, unknown>));
    });

  it('goes to the provider and the technician on the order', async () => {
    for (const worker of [
      { id: 'prov', role: 'PROVIDER' },
      { id: 'tech', role: 'TECHNICIAN' },
    ]) {
      expect(
        (await view(order(false), worker)).customerPhoneForWorker,
      ).toBe('+8801712344585');
    }
  });

  it('is withheld once the customer has verified their number', async () => {
    expect(
      (await view(order(true), { id: 'prov', role: 'PROVIDER' }))
        .customerPhoneForWorker,
    ).toBeNull();
  });

  it('is withheld from a provider who is not on this order, and from the customer', async () => {
    for (const other of [
      { id: 'someone-else', role: 'PROVIDER' },
      { id: 'cust', role: 'CUSTOMER' },
      undefined,
    ]) {
      expect(
        (await view(order(false), other)).customerPhoneForWorker,
      ).toBeNull();
    }
  });

  it('is withheld while the order is only offered (nobody has accepted)', async () => {
    const offered = { ...order(false), orderStatus: 'PENDING', acceptedAt: null };
    expect(
      (await view(offered, { id: 'prov', role: 'PROVIDER' }))
        .customerPhoneForWorker,
    ).toBeNull();
  });
});

describe('buildOrderPeople: the avatar row', () => {
  const order = {
    customer: { user: { id: 'cust', name: 'Rafi', profilePhoto: 'c.jpg' } },
    provider: { companyName: 'Super Fix', user: { id: 'prov', name: 'Manik' } },
    technician: { user: { id: 'tech', name: 'Hamid', profilePhoto: 't.jpg' } },
    counselor: { id: 'coun', name: 'Nadia', profilePhoto: 'n.jpg' },
    createdBy: { id: 'adm', name: 'Owner', role: 'ADMIN', profilePhoto: 'a.jpg' },
  };

  it('gives staff everyone, the provider by their company name', () => {
    const people = buildOrderPeople(order, { id: 'adm', role: 'ADMIN' });
    expect(people).toEqual([
      { userId: 'cust', role: 'CUSTOMER', name: 'Rafi', photoUrl: 'c.jpg' },
      { userId: 'prov', role: 'PROVIDER', name: 'Super Fix', photoUrl: null },
      { userId: 'tech', role: 'TECHNICIAN', name: 'Hamid', photoUrl: 't.jpg' },
      { userId: 'coun', role: 'COUNSELOR', name: 'Nadia', photoUrl: 'n.jpg' },
      { userId: 'adm', role: 'ADMIN', name: 'Owner', photoUrl: 'a.jpg' },
    ]);
  });

  it('gives the order’s provider and technician the counselor too', () => {
    for (const viewer of [{ id: 'prov', role: 'PROVIDER' }, { id: 'tech', role: 'TECHNICIAN' }]) {
      expect(buildOrderPeople(order, viewer).map((person) => person.role)).toContain('COUNSELOR');
    }
  });

  it('never gives the office people to the customer, or to a provider who is not on the order', () => {
    for (const viewer of [{ id: 'cust', role: 'CUSTOMER' }, { id: 'other', role: 'PROVIDER' }, undefined]) {
      expect(buildOrderPeople(order, viewer).map((person) => person.role)).toEqual(['CUSTOMER', 'PROVIDER', 'TECHNICIAN']);
    }
  });

  it('leaves out an office creator who is already the counselor, and a technician nobody assigned', () => {
    const people = buildOrderPeople(
      { ...order, technician: null, createdBy: { id: 'coun', name: 'Nadia', role: 'COUNSELOR' } },
      { id: 'adm', role: 'ADMIN' },
    );
    expect(people.map((person) => person.role)).toEqual(['CUSTOMER', 'PROVIDER', 'COUNSELOR']);
  });
});
