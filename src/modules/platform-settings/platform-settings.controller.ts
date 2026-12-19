import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import {
  PartnerDueLimitDto,
  PlatformOrderCommissionDto,
  PartnerOrderChargeDto,
} from './dto/partner-order-charge.dto';
import { PlatformSettingsService } from './platform-settings.service';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Platform settings')
@Auth(UserRole.ADMIN)
@Controller('admin/platform-settings')
export class PlatformSettingsController {
  constructor(private readonly settings: PlatformSettingsService) {}

  @CounselorMay('canViewEarnings', 'canSetCommission')
  @Get('partner-order-charge')
  @ApiOperation({
    summary:
      'ADMIN: the charge on orders partners create for their own clients',
  })
  getPartnerOrderCharge() {
    return this.settings.getPartnerOrderCharge();
  }

  @CounselorMay('canSetCommission')
  @Patch('partner-order-charge')
  @ApiOperation({
    summary:
      'ADMIN: turn that charge on or off and set its percent (new orders only)',
  })
  setPartnerOrderCharge(
    @Body() dto: PartnerOrderChargeDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.settings.setPartnerOrderCharge(dto, req.user.id);
  }

  @CounselorMay('canViewEarnings', 'canSetCommission')
  @Get('partner-due-limit')
  @ApiOperation({
    summary:
      'ADMIN: how much a partner may owe and still accept work (partners without their own limit)',
  })
  getPartnerDueLimit() {
    return this.settings.getPartnerDueLimit();
  }

  @CounselorMay('canSetCommission')
  @Patch('partner-due-limit')
  @ApiOperation({
    summary:
      'ADMIN: set the due limit every partner without their own starts from',
  })
  setPartnerDueLimit(
    @Body() dto: PartnerDueLimitDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.settings.setPartnerDueLimit(dto.limit, req.user.id);
  }

  @CounselorMay('canViewEarnings', 'canSetCommission')
  @Get('platform-order-commission')
  @ApiOperation({
    summary:
      'ADMIN: the global commission on orders from the platform (partners without their own rate)',
  })
  getPlatformOrderCommission() {
    return this.settings.getPlatformOrderCommission();
  }

  @CounselorMay('canSetCommission')
  @Patch('platform-order-commission')
  @ApiOperation({
    summary:
      'ADMIN: set the global commission on platform orders (new orders; own rates are kept)',
  })
  setPlatformOrderCommission(
    @Body() dto: PlatformOrderCommissionDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.settings.setPlatformOrderCommission(dto.rate, req.user.id);
  }
}
