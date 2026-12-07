import { IsBoolean, IsOptional } from 'class-validator';
import type { CounselorPermissions } from '../../auth/counselor-permissions';

/** The switches to change (any subset). Unknown keys are refused by validation. */
export class CounselorPermissionsDto implements Partial<CounselorPermissions> {
  @IsOptional()
  @IsBoolean()
  canManageServices?: boolean;

  @IsOptional()
  @IsBoolean()
  canChatWithMembers?: boolean;

  @IsOptional()
  @IsBoolean()
  canViewMemberDetails?: boolean;

  @IsOptional()
  @IsBoolean()
  canAddMembers?: boolean;

  @IsOptional()
  @IsBoolean()
  canBanMembers?: boolean;

  @IsOptional()
  @IsBoolean()
  canManageTechnicians?: boolean;

  @IsOptional()
  @IsBoolean()
  canCreateOrders?: boolean;

  @IsOptional()
  @IsBoolean()
  canAssignOrders?: boolean;

  @IsOptional()
  @IsBoolean()
  canSendToRevision?: boolean;

  @IsOptional()
  @IsBoolean()
  canReviewExpenses?: boolean;

  @IsOptional()
  @IsBoolean()
  canSetCommission?: boolean;

  @IsOptional()
  @IsBoolean()
  canManagePayouts?: boolean;

  @IsOptional()
  @IsBoolean()
  canViewEarnings?: boolean;

  @IsOptional()
  @IsBoolean()
  canManageDues?: boolean;

  @IsOptional()
  @IsBoolean()
  canViewLevels?: boolean;

  @IsOptional()
  @IsBoolean()
  canManageLevels?: boolean;

  @IsOptional()
  @IsBoolean()
  canViewKyc?: boolean;

  @IsOptional()
  @IsBoolean()
  canReviewKyc?: boolean;

  @IsOptional()
  @IsBoolean()
  canModerateReviews?: boolean;

  @IsOptional()
  @IsBoolean()
  canHoldOrders?: boolean;

  @IsOptional()
  @IsBoolean()
  canChangeOrderStatus?: boolean;

  @IsOptional()
  @IsBoolean()
  canIssueQuotations?: boolean;

  @IsOptional()
  @IsBoolean()
  canSendBroadcasts?: boolean;

  @IsOptional()
  @IsBoolean()
  canManageWelcomeBanner?: boolean;

  @IsOptional()
  @IsBoolean()
  canEditCompanyProfile?: boolean;

  @IsOptional()
  @IsBoolean()
  canSeePhoneNumbers?: boolean;

  @IsOptional()
  @IsBoolean()
  canHandoverOrders?: boolean;
}
