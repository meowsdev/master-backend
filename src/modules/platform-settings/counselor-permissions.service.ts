import { Injectable } from '@nestjs/common';
import {
  COUNSELOR_FIXED_PERMISSIONS,
  CounselorPermissions,
} from '../auth/counselor-permissions';

/*
 * What counselors may do. Fixed since the owner closed the admin's switch panel (2026-12-07): every counselor works
 * the orders and support as an admin does (COUNSELOR_FIXED_PERMISSIONS). The old switches saved in
 * PlatformSetting.counselorPermissions are no longer read; the column stays, unused.
 */
@Injectable()
export class CounselorPermissionsService {
  get(): CounselorPermissions {
    return COUNSELOR_FIXED_PERMISSIONS;
  }

  /** Kept for older web pages that still send switches: nothing changes, the fixed set comes back. */
  update(): CounselorPermissions {
    return COUNSELOR_FIXED_PERMISSIONS;
  }
}
