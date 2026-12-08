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
  UseGuards,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import type { Request } from 'express';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ORDER_STAFF_ROLES, TECHNICIAN_MANAGER_ROLES } from '../auth/role-policy';
import {
  AdminCreateTechnicianDto,
  AssignTechnicianAgencyDto,
  ProviderAddTechnicianDto,
  UpdateMyTechnicianLocationDto,
} from './dto/technician-profile.dto';
import { TechnicianProfileService } from './technician-profile.service';

type AuthenticatedRequest = Request & { user: { id: string } };

@ApiTags('Technician Profile')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('technician-profile')
export class TechnicianProfileController {
  constructor(
    private readonly technicianProfileService: TechnicianProfileService,
  ) {}

  // ---- Admin only: creating technicians and attaching them to providers ----

  @CounselorMay('canManageTechnicians')
  @Get()
  @Roles(...TECHNICIAN_MANAGER_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'ADMIN: list all technicians with their provider' })
  list() {
    return this.technicianProfileService.listForAdmin();
  }

  @CounselorMay('canManageTechnicians')
  @Post()
  @Roles(...TECHNICIAN_MANAGER_ROLES)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'ADMIN: create a technician account' })
  create(@Body() data: AdminCreateTechnicianDto) {
    return this.technicianProfileService.createByAdmin(data);
  }

  @CounselorMay('canManageTechnicians')
  @Patch(':id/agency')
  @Roles(...TECHNICIAN_MANAGER_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'ADMIN: attach a technician to a provider (or detach with null)' })
  assignAgency(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: AssignTechnicianAgencyDto,
  ) {
    return this.technicianProfileService.assignAgency(id, data.providerAgencyId);
  }

  @CounselorMay('canManageTechnicians')
  @Delete(':id')
  @Roles(...TECHNICIAN_MANAGER_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'ADMIN: delete a technician profile' })
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.technicianProfileService.removeByAdmin(id);
  }

  // ---- Any office staff, on a provider's team (owner, 2026-12-09): add or remove; moving and deleting stay ADMIN ----

  @Post('provider/:providerUserId/team')
  @Roles(...ORDER_STAFF_ROLES)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "STAFF: add a technician to a provider's team (same rules as the provider adding one)" })
  addToProviderTeam(@Param('providerUserId', new ParseUUIDPipe()) providerUserId: string, @Body() data: ProviderAddTechnicianDto) {
    return this.technicianProfileService.addToMyTeam(providerUserId, data);
  }

  @Delete('provider/:providerUserId/team/:id')
  @Roles(...ORDER_STAFF_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "STAFF: remove a technician from a provider's team (refused while they have a job running)" })
  removeFromProviderTeam(
    @Param('providerUserId', new ParseUUIDPipe()) providerUserId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.technicianProfileService.removeFromMyTeam(providerUserId, id);
  }

  // ---- A provider's own team ----

  @Get('my-team')
  @Roles(UserRole.PROVIDER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'PROVIDER: list my own technicians' })
  listMyTeam(@Req() req: AuthenticatedRequest) {
    return this.technicianProfileService.listMyTeam(req.user.id);
  }

  @Post('my-team')
  @Roles(UserRole.PROVIDER)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'PROVIDER: add a technician to my own team' })
  addToMyTeam(@Req() req: AuthenticatedRequest, @Body() data: ProviderAddTechnicianDto) {
    return this.technicianProfileService.addToMyTeam(req.user.id, data);
  }

  @Delete('my-team/:id')
  @Roles(UserRole.PROVIDER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'PROVIDER: remove a technician from my own team (refused while they have a job running)' })
  removeFromMyTeam(@Req() req: AuthenticatedRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.technicianProfileService.removeFromMyTeam(req.user.id, id);
  }

  // ---- A technician looking at / updating themselves ----

  @Get('me')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get my technician profile' })
  findMine(@Req() req: AuthenticatedRequest) {
    return this.technicianProfileService.findMine(req.user.id);
  }

  @Patch('me/location')
  @Roles(UserRole.TECHNICIAN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'TECHNICIAN: update my current location (the only self-service change)' })
  updateMyLocation(
    @Req() req: AuthenticatedRequest,
    @Body() data: UpdateMyTechnicianLocationDto,
  ) {
    return this.technicianProfileService.updateMyLocation(req.user.id, data);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get technician profile by id' })
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.technicianProfileService.findOne(id);
  }
}
