import { PartnerDiscoveryService } from './partner-discovery.service';
import type { UserPresence } from '../chat/user-presence';

const partner = (id: string, extra: Record<string, unknown> = {}) => ({
  kind: 'DIGITAL',
  rating: 4,
  companyName: null,
  totalCompletedOrders: 0,
  isAvailable: true,
  ...extra,
  user: {
    id,
    name: id,
    profilePhoto: null,
    serviceAssignments: [],
    addresses: [],
  },
});

describe('PartnerDiscoveryService', () => {
  const prisma = { partnerProfile: { findMany: jest.fn() } };
  /** What the service asked the database for, the first time it asked. */
  const askedFor = () =>
    (prisma.partnerProfile.findMany.mock.calls[0] as [{ where: unknown }])[0];

  const withOnline = (ids: string[]): UserPresence => ({
    onlineUserIds: (candidates) =>
      new Set(candidates.filter((id) => ids.includes(id))),
    isUserOnline: (id) => ids.includes(id),
  });

  beforeEach(() => jest.resetAllMocks());

  it('asks only for partners who have not switched themselves off', async () => {
    prisma.partnerProfile.findMany.mockResolvedValue([]);
    const service = new PartnerDiscoveryService(
      prisma as never,
      withOnline([]),
    );
    await service.discover({});
    expect(askedFor().where).toMatchObject({ isDiscoverable: true });
  });

  it('puts whoever is online first, however they are rated', async () => {
    prisma.partnerProfile.findMany.mockResolvedValue([
      partner('best-but-asleep', { rating: 5 }),
      partner('online-and-ok', { rating: 3 }),
    ]);
    const service = new PartnerDiscoveryService(
      prisma as never,
      withOnline(['online-and-ok']),
    );

    const cards = await service.discover({});

    expect(cards.map((card) => card.userId)).toEqual([
      'online-and-ok',
      'best-but-asleep',
    ]);
    expect(cards[0].isOnline).toBe(true);
    expect(cards[1].isOnline).toBe(false);
  });

  it('falls back to the rating when both are online', async () => {
    prisma.partnerProfile.findMany.mockResolvedValue([
      partner('ok', { rating: 3 }),
      partner('great', { rating: 5 }),
    ]);
    const service = new PartnerDiscoveryService(
      prisma as never,
      withOnline(['ok', 'great']),
    );

    const cards = await service.discover({});

    expect(cards.map((card) => card.userId)).toEqual(['great', 'ok']);
  });

  it('still answers when sockets are not wired in, with nobody online', async () => {
    prisma.partnerProfile.findMany.mockResolvedValue([partner('someone')]);
    const service = new PartnerDiscoveryService(prisma as never);

    const cards = await service.discover({});

    expect(cards[0].isOnline).toBe(false);
  });

  it('never answers with a phone number or an address', async () => {
    prisma.partnerProfile.findMany.mockResolvedValue([partner('someone')]);
    const service = new PartnerDiscoveryService(
      prisma as never,
      withOnline([]),
    );

    const [card] = await service.discover({});

    expect(card).not.toHaveProperty('mobileNumber');
    expect(card).not.toHaveProperty('addresses');
  });
});
