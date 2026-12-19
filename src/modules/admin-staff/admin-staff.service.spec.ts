import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AdminStaffService } from './admin-staff.service';

function build(
  options: {
    existing?: { role: string } | null;
    target?: { id: string; role: string; status: string } | null;
    activeAdmins?: number;
  } = {},
) {
  const tx = {
    user: {
      create: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve({ id: 'new', ...data }),
        ),
      update: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve({ id: 'staff', ...data }),
        ),
      count: jest.fn().mockResolvedValue(options.activeAdmins ?? 1),
    },
    counselorProfile: { create: jest.fn(), upsert: jest.fn() },
    refreshToken: { updateMany: jest.fn() },
  };
  const prisma = {
    user: {
      findFirst: jest.fn().mockResolvedValue(options.existing ?? null),
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.target === undefined
            ? { id: 'staff', role: 'SUPPORT', status: 'ACTIVE' }
            : options.target,
        ),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  return { service: new AdminStaffService(prisma as never), tx, prisma };
}

const ADMIN = { id: 'admin' };

describe('adding staff', () => {
  it('creates an active staff account in the chosen position', async () => {
    const { service, tx } = build();
    const user = await service.create({
      mobileNumber: '+8801712345678',
      name: '  Rahim  ',
      role: 'SUPPORT',
    });
    expect(user).toMatchObject({
      mobileNumber: '+8801712345678',
      name: 'Rahim',
      role: 'SUPPORT',
      status: 'ACTIVE',
    });
    expect(tx.counselorProfile.create).not.toHaveBeenCalled();
  });

  it('gives a counselor the profile row their chats need', async () => {
    const { service, tx } = build();
    await service.create({
      mobileNumber: '+8801712345678',
      name: 'Karim',
      role: 'COUNSELOR',
    });
    expect(tx.counselorProfile.create).toHaveBeenCalledWith({
      data: { userId: 'new' },
    });
  });

  it('refuses a number that already belongs to anyone (one number, one role), however it is written', async () => {
    const { service, prisma } = build({ existing: { role: 'CLIENT' } });
    await expect(
      service.create({ mobileNumber: '+8801712345678', name: 'X', role: 'HR' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          mobileNumber: {
            in: ['+8801712345678', '8801712345678', '01712345678'],
          },
        },
      }),
    );
  });
});

describe('changing staff', () => {
  it('changes the position and signs them out so the new screen applies at once', async () => {
    const { service, tx } = build();
    await service.update('staff', { role: 'MANAGER' }, ADMIN);
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { role: 'MANAGER' } }),
    );
    expect(tx.refreshToken.updateMany).toHaveBeenCalled();
  });

  it('turns an account off (signed out) and back on', async () => {
    const { service, tx } = build();
    await service.update('staff', { status: 'SUSPENDED' }, ADMIN);
    expect(tx.refreshToken.updateMany).toHaveBeenCalled();
    const again = build({
      target: { id: 'staff', role: 'SUPPORT', status: 'SUSPENDED' },
    });
    await again.service.update('staff', { status: 'ACTIVE' }, ADMIN);
    expect(again.tx.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('never touches the admin themselves or a non-staff account', async () => {
    await expect(
      build({
        target: { id: 'admin', role: 'ADMIN', status: 'ACTIVE' },
      }).service.update('admin', { role: 'HR' }, ADMIN),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build({
        target: { id: 'admin', role: 'ADMIN', status: 'ACTIVE' },
      }).service.update('admin', { status: 'SUSPENDED' }, ADMIN),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build({
        target: { id: 'c', role: 'CLIENT', status: 'ACTIVE' },
      }).service.update('c', { role: 'MANAGER' }, ADMIN),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("changes another admin's position and signs them out", async () => {
    const { service, tx } = build({
      target: { id: 'other-admin', role: 'ADMIN', status: 'ACTIVE' },
    });
    await service.update('other-admin', { role: 'COUNSELOR' }, ADMIN);
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { role: 'COUNSELOR' } }),
    );
    expect(tx.counselorProfile.upsert).toHaveBeenCalled();
    expect(tx.refreshToken.updateMany).toHaveBeenCalled();
  });

  it('turns another admin off', async () => {
    const { service, tx } = build({
      target: { id: 'other-admin', role: 'ADMIN', status: 'ACTIVE' },
    });
    await service.update('other-admin', { status: 'SUSPENDED' }, ADMIN);
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'SUSPENDED' } }),
    );
  });

  it('makes a staff member an admin', async () => {
    const { service, tx } = build();
    await service.update('staff', { role: 'ADMIN' }, ADMIN);
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { role: 'ADMIN' } }),
    );
    expect(tx.user.count).not.toHaveBeenCalled();
  });

  it('refuses a change that would leave no active admin', async () => {
    const { service } = build({
      target: { id: 'other-admin', role: 'ADMIN', status: 'ACTIVE' },
      activeAdmins: 0,
    });
    await expect(
      service.update('other-admin', { role: 'HR' }, ADMIN),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
