import { setCounselorPermissionsCache, toCounselorPermissions } from '../auth/counselor-permissions';
import { CounselorPermissionsDto } from './dto/counselor-permissions.dto';
import { CounselorPermissionsService } from './counselor-permissions.service';

describe('CounselorPermissionsService.update', () => {
  afterEach(() => setCounselorPermissionsCache(toCounselorPermissions({})));

  it('changes only the switch sent; the others keep their value (the DTO holds the rest as undefined)', async () => {
    let stored: unknown = { canSendToRevision: true, canHoldOrders: true };
    const prisma = {
      platformSetting: {
        findUnique: jest.fn(() => Promise.resolve({ counselorPermissions: stored })),
        upsert: jest.fn(({ update }: { update: { counselorPermissions: unknown } }) => {
          stored = update.counselorPermissions;
          return Promise.resolve({});
        }),
      },
    };
    const service = new CounselorPermissionsService(prisma as never);
    const dto = Object.assign(new CounselorPermissionsDto(), { canCreateOrders: true });

    const saved = await service.update(dto, 'admin');

    expect(saved.canCreateOrders).toBe(true);
    expect(saved.canSendToRevision).toBe(true);
    expect(saved.canHoldOrders).toBe(true);
  });
});
