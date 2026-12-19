import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { AdminMembersService } from './admin-members.service';
import { CreateMemberDto } from './dto/create-member.dto';
import { ModerateMemberDto } from './dto/moderate-member.dto';
import {
  SetCommissionDto,
  SetAutoApproveDto,
  SetDueLimitDto,
  SetOwnOrderChargeDto,
} from './dto/set-commission.dto';
import {
  AdminPartnerProfileDto,
  AdminPartnerSkillsDto,
} from './dto/permanent-partner.dto';
import { SetServiceAreasDto } from '../partner-service-areas/dto/set-service-areas.dto';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Admin members')
@Auth([UserRole.ADMIN, UserRole.MANAGER])
@Controller('admin/members')
export class AdminMembersController {
  constructor(private readonly members: AdminMembersService) {}

  @CounselorMay('canAddMembers')
  @Post()
  @ApiOperation({ summary: 'Add a partner or a client by phone number' })
  create(@Body() dto: CreateMemberDto) {
    return this.members.create(dto);
  }

  @CounselorMay('canViewMemberDetails')
  @Get(':memberId')
  @ApiOperation({
    summary: 'Full details of a partner, specialist or client',
  })
  details(@Param('memberId', new ParseUUIDPipe()) memberId: string) {
    return this.members.getDetails(memberId);
  }

  @CounselorMay('canSetCommission')
  @Patch(':memberId/commission')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "Set a partner's own commission percent (admin only)",
  })
  setCommission(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetCommissionDto,
  ) {
    return this.members.setCommission(memberId, dto.commissionRate);
  }

  @CounselorMay('canSetCommission')
  @Patch(':memberId/due-limit')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Set how much this partner may owe and still accept work, in taka; null follows the shared limit (admin only)',
  })
  setDueLimit(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetDueLimitDto,
  ) {
    return this.members.setDueLimit(memberId, dto.dueLimit);
  }

  @CounselorMay('canSetCommission')
  @Patch(':memberId/auto-approve')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "Turn a partner's auto-approval on or off: requests and costs unanswered for an hour are approved (admin only)",
  })
  setAutoApprove(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetAutoApproveDto,
  ) {
    return this.members.setAutoApprove(memberId, dto.enabled);
  }

  @CounselorMay('canSetCommission')
  @Patch(':memberId/own-order-charge')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "Set a partner's charge on orders they create themselves; null follows the global rule (admin only)",
  })
  setOwnOrderCharge(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetOwnOrderChargeDto,
  ) {
    return this.members.setOwnOrderCharge(memberId, dto.rate);
  }

  // A partner set up fully by an admin (owner, 2026-12-09: company employees, docs/permanent-partners.md). Admin only.
  @Patch(':memberId/company-employee')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Mark a partner as a company employee ("Permanent": commission 100%, own upazilas, no specialists) or back (admin only)',
  })
  setCompanyEmployee(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetAutoApproveDto,
  ) {
    return this.members.setCompanyEmployee(memberId, dto.enabled);
  }

  @Patch(':memberId/auto-verified')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Let a partner get orders without an approved KYC, shown as verified (admin only)',
  })
  setAutoVerified(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetAutoApproveDto,
  ) {
    return this.members.setAutoVerified(memberId, dto.enabled);
  }

  // Paid verification (owner, 2026-12-17): the blue tick, switched on by hand once the payment is in. Admin only.
  @Patch(':memberId/pay-verified')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Mark a member as paid-verified (blue tick beside their name) or back (admin only)',
  })
  setPayVerified(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetAutoApproveDto,
  ) {
    return this.members.setPayVerified(memberId, dto.enabled);
  }

  @Patch(':memberId/partner-profile')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "Edit a partner's name, shop / company name and home area (admin only)",
  })
  setPartnerProfile(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: AdminPartnerProfileDto,
  ) {
    return this.members.setPartnerProfile(memberId, dto);
  }

  @Put(':memberId/service-areas')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'Replace the upazilas a partner takes orders in (admin only)',
  })
  setPartnerAreas(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetServiceAreasDto,
  ) {
    return this.members.setPartnerAreas(memberId, dto.areas);
  }

  @Put(':memberId/skills')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'Replace the services (skills) a partner works in (admin only)',
  })
  setPartnerSkills(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: AdminPartnerSkillsDto,
  ) {
    return this.members.setPartnerSkills(memberId, dto.serviceIds);
  }

  @CounselorMay('canBanMembers')
  @Post(':memberId/moderation')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Restrict, block or ban a member, or lift it' })
  moderate(
    @Req() req: { user: { id: string; role: string } },
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: ModerateMemberDto,
  ) {
    return this.members.moderate(req.user, memberId, dto.action, dto.reason);
  }
}
