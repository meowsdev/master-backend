import { COUNSELOR_FIXED_PERMISSIONS } from '../auth/counselor-permissions';
import { CounselorPermissionsService } from './counselor-permissions.service';

describe('CounselorPermissionsService', () => {
  it('always gives the fixed set; an old page saving switches changes nothing', () => {
    const service = new CounselorPermissionsService();
    expect(service.get()).toBe(COUNSELOR_FIXED_PERMISSIONS);
    expect(service.update()).toBe(COUNSELOR_FIXED_PERMISSIONS);
  });
});
