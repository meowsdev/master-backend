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
  UseGuards,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminMembersService } from './admin-members.service';
import { CreateMemberDto } from './dto/create-member.dto';
import { ModerateMemberDto } from './dto/moderate-member.dto';
import {
  SetCommissionDto, SetAutoApproveDto,
  SetOwnOrderChargeDto,
} from './dto/set-commission.dto';
import { AdminProviderProfileDto, AdminProviderSkillsDto } from './dto/permanent-provider.dto';
import { SetServiceAreasDto } from '../provider-service-areas/dto/set-service-areas.dto';

@ApiTags('Admin members')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.MANAGER)
@Controller('admin/members')
export class AdminMembersController {
  constructor(private readonly members: AdminMembersService) {}

  @CounselorMay('canAddMembers')
  @Post()
  @ApiOperation({ summary: 'Add a provider or a customer by phone number' })
  create(@Body() dto: CreateMemberDto) {
    return this.members.create(dto);
  }

  @CounselorMay('canViewMemberDetails')
  @Get(':memberId')
  @ApiOperation({
    summary: 'Full details of a provider, technician or customer',
  })
  details(@Param('memberId', new ParseUUIDPipe()) memberId: string) {
    return this.members.getDetails(memberId);
  }

  @CounselorMay('canSetCommission')
  @Patch(':memberId/commission')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "Set a provider's own commission percent (admin only)",
  })
  setCommission(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetCommissionDto,
  ) {
    return this.members.setCommission(memberId, dto.commissionRate);
  }

  @CounselorMay('canSetCommission')
  @Patch(':memberId/auto-approve')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "Turn a provider's auto-approval on or off: requests and costs unanswered for an hour are approved (admin only)",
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
      "Set a provider's charge on orders they create themselves; null follows the global rule (admin only)",
  })
  setOwnOrderCharge(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetOwnOrderChargeDto,
  ) {
    return this.members.setOwnOrderCharge(memberId, dto.rate);
  }

  // A provider set up fully by an admin (owner, 2026-12-09: company employees, docs/permanent-providers.md). Admin only.
  @Patch(':memberId/company-employee')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Mark a provider as a company employee ("Permanent": commission 100%, own upazilas, no technicians) or back (admin only)' })
  setCompanyEmployee(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetAutoApproveDto,
  ) {
    return this.members.setCompanyEmployee(memberId, dto.enabled);
  }

  @Patch(':memberId/auto-verified')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Let a provider get orders without an approved KYC, shown as verified (admin only)' })
  setAutoVerified(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetAutoApproveDto,
  ) {
    return this.members.setAutoVerified(memberId, dto.enabled);
  }

  @Patch(':memberId/provider-profile')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "Edit a provider's name, shop / company name and home area (admin only)" })
  setProviderProfile(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: AdminProviderProfileDto,
  ) {
    return this.members.setProviderProfile(memberId, dto);
  }

  @Put(':memberId/service-areas')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Replace the upazilas a provider takes orders in (admin only)' })
  setProviderAreas(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: SetServiceAreasDto,
  ) {
    return this.members.setProviderAreas(memberId, dto.areas);
  }

  @Put(':memberId/skills')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Replace the services (skills) a provider works in (admin only)' })
  setProviderSkills(
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
    @Body() dto: AdminProviderSkillsDto,
  ) {
    return this.members.setProviderSkills(memberId, dto.serviceIds);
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
