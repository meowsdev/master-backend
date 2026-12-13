import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import {
  AcceptPartnerTermsDto,
  PublishPartnerTermsDto,
} from './dto/partner-terms.dto';
import { PartnerTermsService } from './partner-terms.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Partner terms')
/**
 * Public (owner, 2026-12-08): the partner terms in force, read-only, for anyone opening Company Info in Support, a
 * visitor who may join as a partner included. The same text a partner reads before sending a KYC.
 */
@ApiTags('Partner terms')
@Controller('partner-terms')
export class PartnerTermsPublicController {
  constructor(private readonly terms: PartnerTermsService) {}

  @Get('public')
  @ApiOperation({ summary: 'Public: the partner terms in force now (read-only)' })
  current() {
    return this.terms.current();
  }
}

@Auth()
@Controller()
export class PartnerTermsController {
  constructor(private readonly terms: PartnerTermsService) {}

  @CounselorMay('canReviewKyc')
  @Get('partner-terms/current')
  @Roles(
    UserRole.PARTNER,
    UserRole.CLIENT,
    UserRole.SPECIALIST,
    UserRole.ADMIN,
    UserRole.MANAGER,
  )
  @ApiOperation({
    summary: 'The partner terms in force now (shown before sending a KYC)',
  })
  current() {
    return this.terms.current();
  }

  @Get('partner-terms/me')
  @Roles(UserRole.PARTNER, UserRole.CLIENT, UserRole.SPECIALIST)
  @ApiOperation({
    summary:
      'PARTNER: the current terms and whether I still have to accept them',
  })
  mine(@Req() req: AuthenticatedRequest) {
    return this.terms.mine(req.user.id);
  }

  @Post('partner-terms/accept')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.PARTNER, UserRole.CLIENT, UserRole.SPECIALIST)
  @ApiOperation({
    summary:
      'PARTNER: accept the current version of the terms (recorded as proof)',
  })
  accept(
    @Req() req: AuthenticatedRequest,
    @Body() dto: AcceptPartnerTermsDto,
  ) {
    return this.terms.accept(req.user.id, dto.version);
  }

  // Admin only (owner, 2026-12-07): counselors approve partners, but the terms stay the admin's.
  @Get('admin/partner-terms')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: 'ADMIN: every version of the partner terms, newest first',
  })
  versions() {
    return this.terms.versions();
  }

  @Post('admin/partner-terms')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'ADMIN: publish a new version; approved partners are asked to accept it on their next visit',
  })
  publish(
    @Body() dto: PublishPartnerTermsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.terms.publish(dto, req.user.id);
  }
}
