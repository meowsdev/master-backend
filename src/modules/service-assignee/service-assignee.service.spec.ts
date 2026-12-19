import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ServiceAssigneeService } from './service-assignee.service';

/**
 * Who may save their own skills. A partner or specialist always could; someone who applied to be a partner is
 * still a CLIENT until an admin approves them, and their verification form asks for their skills
 * (docs/digital-service.md), so they may save them too.
 */
describe('saving my own skills', () => {
  const USER = '11111111-1111-4111-8111-111111111111';

  const build = (user: Record<string, unknown> | null) => {
    const tx = {
      serviceAssignee: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        upsert: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(user) },
      service: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
    } as unknown as PrismaService;
    return { service: new ServiceAssigneeService(prisma), prisma };
  };

  it('lets a partner save them, as before', async () => {
    const { service } = build({
      id: USER,
      role: 'PARTNER',
      status: 'ACTIVE',
      partnerProfile: null,
    });
    await expect(service.syncMySkills(USER, [])).resolves.toEqual([]);
  });

  it('lets someone who applied to be a partner save them, though they are still a client', async () => {
    const { service } = build({
      id: USER,
      role: 'CLIENT',
      status: 'ACTIVE',
      partnerProfile: { id: 'p1' },
    });
    await expect(service.syncMySkills(USER, [])).resolves.toEqual([]);
  });

  it('still refuses a plain client who never applied', async () => {
    const { service } = build({
      id: USER,
      role: 'CLIENT',
      status: 'ACTIVE',
      partnerProfile: null,
    });
    await expect(service.syncMySkills(USER, [])).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
