import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  AcceptProviderTermsDto,
  PublishProviderTermsDto,
} from './dto/provider-terms.dto';
import { ProviderTermsService } from './provider-terms.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Provider terms')
/**
 * Public (owner, 2026-12-08): the provider terms in force, read-only, for anyone opening Company Info in Support, a
 * visitor who may join as a provider included. The same text a provider reads before sending a KYC.
 */
@ApiTags('Provider terms')
@Controller('provider-terms')
export class ProviderTermsPublicController {
  constructor(private readonly terms: ProviderTermsService) {}

  @Get('public')
  @ApiOperation({ summary: 'Public: the provider terms in force now (read-only)' })
  current() {
    return this.terms.current();
  }
}

@Auth()
@UseGuards(RolesGuard)
@Controller()
export class ProviderTermsController {
  constructor(private readonly terms: ProviderTermsService) {}

  @CounselorMay('canReviewKyc')
  @Get('provider-terms/current')
  @Roles(
    UserRole.PROVIDER,
    UserRole.CUSTOMER,
    UserRole.TECHNICIAN,
    UserRole.ADMIN,
    UserRole.MANAGER,
  )
  @ApiOperation({
    summary: 'The provider terms in force now (shown before sending a KYC)',
  })
  current() {
    return this.terms.current();
  }

  @Get('provider-terms/me')
  @Roles(UserRole.PROVIDER, UserRole.CUSTOMER, UserRole.TECHNICIAN)
  @ApiOperation({
    summary:
      'PROVIDER: the current terms and whether I still have to accept them',
  })
  mine(@Req() req: AuthenticatedRequest) {
    return this.terms.mine(req.user.id);
  }

  @Post('provider-terms/accept')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.PROVIDER, UserRole.CUSTOMER, UserRole.TECHNICIAN)
  @ApiOperation({
    summary:
      'PROVIDER: accept the current version of the terms (recorded as proof)',
  })
  accept(
    @Req() req: AuthenticatedRequest,
    @Body() dto: AcceptProviderTermsDto,
  ) {
    return this.terms.accept(req.user.id, dto.version);
  }

  // Admin only (owner, 2026-12-07): counselors approve providers, but the terms stay the admin's.
  @Get('admin/provider-terms')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'ADMIN: every version of the provider terms, newest first',
  })
  versions() {
    return this.terms.versions();
  }

  @Post('admin/provider-terms')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'ADMIN: publish a new version; approved providers are asked to accept it on their next visit',
  })
  publish(
    @Body() dto: PublishProviderTermsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.terms.publish(dto, req.user.id);
  }
}
