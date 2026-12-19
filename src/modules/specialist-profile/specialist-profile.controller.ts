import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import type { Request } from 'express';
import { Roles } from '../auth/decorators/roles.decorator';
import {
  ORDER_STAFF_ROLES,
  SPECIALIST_MANAGER_ROLES,
} from '../auth/role-policy';
import {
  AdminCreateSpecialistDto,
  AssignSpecialistAgencyDto,
  PartnerAddSpecialistDto,
  UpdateMySpecialistLocationDto,
} from './dto/specialist-profile.dto';
import { SpecialistProfileService } from './specialist-profile.service';
import { Auth } from '../auth/decorators/auth.decorator';

type AuthenticatedRequest = Request & { user: { id: string } };

@ApiTags('Specialist Profile')
@Auth()
@Controller('specialist-profile')
export class SpecialistProfileController {
  constructor(
    private readonly specialistProfileService: SpecialistProfileService,
  ) {}

  // ---- Admin only: creating specialists and attaching them to partners ----

  @CounselorMay('canManageSpecialists')
  @Get()
  @Roles(...SPECIALIST_MANAGER_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'ADMIN: list all specialists with their partner' })
  list() {
    return this.specialistProfileService.listForAdmin();
  }

  @CounselorMay('canManageSpecialists')
  @Post()
  @Roles(...SPECIALIST_MANAGER_ROLES)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'ADMIN: create a specialist account' })
  create(@Body() data: AdminCreateSpecialistDto) {
    return this.specialistProfileService.createByAdmin(data);
  }

  @CounselorMay('canManageSpecialists')
  @Patch(':id/agency')
  @Roles(...SPECIALIST_MANAGER_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'ADMIN: attach a specialist to a partner (or detach with null)',
  })
  assignAgency(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: AssignSpecialistAgencyDto,
  ) {
    return this.specialistProfileService.assignAgency(id, data.partnerAgencyId);
  }

  @CounselorMay('canManageSpecialists')
  @Delete(':id')
  @Roles(...SPECIALIST_MANAGER_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'ADMIN: delete a specialist profile' })
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.specialistProfileService.removeByAdmin(id);
  }

  // ---- Any office staff, on a partner's team (owner, 2026-12-09): add or remove; moving and deleting stay ADMIN ----

  @Post('partner/:partnerUserId/team')
  @Roles(...ORDER_STAFF_ROLES)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      "STAFF: add a specialist to a partner's team (same rules as the partner adding one)",
  })
  addToPartnerTeam(
    @Param('partnerUserId', new ParseUUIDPipe()) partnerUserId: string,
    @Body() data: PartnerAddSpecialistDto,
  ) {
    return this.specialistProfileService.addToMyTeam(partnerUserId, data);
  }

  @Delete('partner/:partnerUserId/team/:id')
  @Roles(...ORDER_STAFF_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "STAFF: remove a specialist from a partner's team (refused while they have a job running)",
  })
  removeFromPartnerTeam(
    @Param('partnerUserId', new ParseUUIDPipe()) partnerUserId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.specialistProfileService.removeFromMyTeam(partnerUserId, id);
  }

  // ---- A partner's own team ----

  @Get('my-team')
  @Roles(UserRole.PARTNER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'PARTNER: list my own specialists' })
  listMyTeam(@Req() req: AuthenticatedRequest) {
    return this.specialistProfileService.listMyTeam(req.user.id);
  }

  @Post('my-team')
  @Roles(UserRole.PARTNER)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'PARTNER: add a specialist to my own team' })
  addToMyTeam(
    @Req() req: AuthenticatedRequest,
    @Body() data: PartnerAddSpecialistDto,
  ) {
    return this.specialistProfileService.addToMyTeam(req.user.id, data);
  }

  @Delete('my-team/:id')
  @Roles(UserRole.PARTNER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'PARTNER: remove a specialist from my own team (refused while they have a job running)',
  })
  removeFromMyTeam(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.specialistProfileService.removeFromMyTeam(req.user.id, id);
  }

  // ---- A specialist looking at / updating themselves ----

  @Get('me')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get my specialist profile' })
  findMine(@Req() req: AuthenticatedRequest) {
    return this.specialistProfileService.findMine(req.user.id);
  }

  @Patch('me/location')
  @Roles(UserRole.SPECIALIST)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'SPECIALIST: update my current location (the only self-service change)',
  })
  updateMyLocation(
    @Req() req: AuthenticatedRequest,
    @Body() data: UpdateMySpecialistLocationDto,
  ) {
    return this.specialistProfileService.updateMyLocation(req.user.id, data);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get specialist profile by id' })
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.specialistProfileService.findOne(id);
  }
}
