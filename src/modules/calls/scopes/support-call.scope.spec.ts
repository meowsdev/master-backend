import { SupportCallScope } from './support-call.scope';

function setup(handlerId: string | null, activeStaff = ['a1', 's1', 'c1']) {
  const prisma = {
    supportThread: {
      findUnique: jest.fn().mockResolvedValue({
        memberId: 'm1',
        member: { name: 'Karim', profilePhoto: null },
      }),
    },
    user: {
      findMany: jest.fn().mockResolvedValue(activeStaff.map((id) => ({ id }))),
    },
    setting: {
      findUnique: jest.fn().mockResolvedValue({
        key: 'company',
        value: { logoUrl: null },
        updatedAt: new Date(),
      }),
    },
  };
  const supportChat = {
    activeHandlerId: jest.fn().mockResolvedValue(handlerId),
  };
  return new SupportCallScope(prisma as never, supportChat as never);
}

describe('SupportCallScope and the support lock', () => {
  it("a member's call rings every support staff member while nobody handles the thread", async () => {
    await expect(
      setup(null).resolve({ id: 'm1', role: 'CLIENT' }, 't1'),
    ).resolves.toMatchObject({ ringUserIds: ['a1', 's1', 'c1'] });
  });

  it('rings only the staff member handling the thread', async () => {
    await expect(
      setup('c1').resolve({ id: 'm1', role: 'CLIENT' }, 't1'),
    ).resolves.toMatchObject({ ringUserIds: ['c1'] });
  });

  it('rings everyone when the handler can no longer take calls (turned off or not support staff)', async () => {
    await expect(
      setup('gone').resolve({ id: 'm1', role: 'CLIENT' }, 't1'),
    ).resolves.toMatchObject({ ringUserIds: ['a1', 's1', 'c1'] });
  });

  it('staff calling the member is unchanged: only the member rings', async () => {
    await expect(
      setup('c1').resolve({ id: 'a1', role: 'ADMIN' }, 't1'),
    ).resolves.toMatchObject({ ringUserIds: ['m1'] });
  });
});
