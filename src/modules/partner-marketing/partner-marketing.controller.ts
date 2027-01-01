import {
  Body,
  Controller,
  Get,
  Patch,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import type { Request } from 'express';
import { Auth } from '../auth/decorators/auth.decorator';
import type { AuthenticatedRequest } from '../../common/actor';
import {
  ProfileArrivalQueryDto,
  ProfileStatsQueryDto,
  SavePartnerShowcaseDto,
  SetDiscoverableDto,
} from './dto/partner-marketing.dto';
import { ProfileVisitService } from './profile-visit.service';
import { ProfileVisitStatsService } from './profile-visit-stats.service';
import { PartnerPageService } from './partner-page.service';
import { isRobotVisit } from './is-robot';
import { visitSourceOf, visitorKeyOf } from './visitor-key';

/**
 * The partner's public profile and the numbers their shared link brings in (owner, 2026-12-31).
 *
 * The first three routes carry no `@Auth` **on purpose**: a profile somebody has to log in to see is a
 * profile nobody can market. They answer with nothing private -- see `PartnerPageService`.
 */
@ApiTags('Partner marketing')
@Controller('partner-page')
export class PartnerMarketingController {
  constructor(
    private readonly profiles: PartnerPageService,
    private readonly visits: ProfileVisitService,
    private readonly stats: ProfileVisitStatsService,
  ) {}

  /** This partner's own link, for the Share button. Made on the first ask and then kept forever. */
  @Get('me/link')
  @Auth([UserRole.PARTNER])
  @ApiOperation({ summary: 'My share link' })
  myLink(@Req() req: AuthenticatedRequest) {
    return this.profiles.linkForUser(req.user.id);
  }

  /** What the link brought in: clicks, arrivals, views, different people, and where they came from. */
  @Get('me/stats')
  @Auth([UserRole.PARTNER])
  @ApiOperation({ summary: 'What my profile link brought in' })
  async myStats(
    @Req() req: AuthenticatedRequest,
    @Query() query: ProfileStatsQueryDto,
  ) {
    const link = await this.profiles.linkForUser(req.user.id);
    const profile = await this.profiles.partnerIdOf(req.user.id);
    return {
      ...(await this.stats.forPartner(profile, query.days ?? 30)),
      link,
    };
  }

  /** The partner's own "find me" switch: off and clients stop finding them in the directory. */
  @Patch('me/visibility')
  @Auth([UserRole.PARTNER])
  @ApiOperation({ summary: 'Switch myself in or out of the partner directory' })
  setVisibility(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SetDiscoverableDto,
  ) {
    return this.profiles.setDiscoverable(req.user.id, dto.isDiscoverable);
  }

  /** What this partner has written on their own page, for their editor to open. */
  @Get('me/showcase')
  @Auth([UserRole.PARTNER])
  @ApiOperation({ summary: 'My own page, as I last saved it' })
  myShowcase(@Req() req: AuthenticatedRequest) {
    return this.profiles.showcaseForUser(req.user.id);
  }

  /** Save it, whole. Anything left out is cleared, so the page is always what the editor last showed. */
  @Patch('me/showcase')
  @Auth([UserRole.PARTNER])
  @ApiOperation({ summary: 'Save my own page' })
  saveShowcase(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SavePartnerShowcaseDto,
  ) {
    return this.profiles.saveShowcase(req.user.id, dto.showcase);
  }

  /**
   * The short link was pressed. Counted here, before the page is reached, because a link shared in WhatsApp
   * can be counted nowhere else.
   */
  @Post('clicks/:code')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "A share link was clicked; where does it go. Takes the share code or the partner's username",
  })
  click(@Req() req: Request, @Param('code') code: string) {
    return this.visits.recordClick(code, whoIsVisiting(req));
  }

  /*
   * NOTE for whoever calls these from a server (the website's own /p and /r routes do): the visitor's
   * `x-forwarded-for`, `user-agent`, `referer` and prefetch headers must be forwarded, or every visitor
   * arrives looking like the website's server -- one visitor key for the lot, and no robot ever filtered.
   */

  /** Fifteen seconds on the page: they read it rather than bouncing straight off. */
  @Post('visits/:visitId/viewed')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'This visit stayed long enough to be a read' })
  viewed(@Param('visitId', new ParseUUIDPipe()) visitId: string) {
    return this.visits.markViewed(visitId);
  }

  /**
   * The same profile, by account id: the app's partner directory holds ids, not usernames, and a partner
   * who has not set a name yet must still open. Declared before `:username` so it is not read as one.
   */
  @Get('user/:userId')
  @ApiOperation({ summary: "A partner's public profile, by their account id" })
  byUserId(@Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.profiles.byUserId(userId);
  }

  /** The profile itself. Declared last so `me/link` and `me/stats` are not read as usernames. */
  @Get(':username')
  @ApiOperation({ summary: "A partner's public profile" })
  async byUsername(
    @Req() req: Request,
    @Param('username') username: string,
    @Query() query: ProfileArrivalQueryDto,
  ) {
    const profile = await this.profiles.byUsername(username);
    const visitor = whoIsVisiting(req);
    // Counting must never cost the page: a visit that cannot be written is not a profile that cannot be read.
    const visit = await this.visits
      .recordArrival({
        partnerId: await this.profiles.partnerIdOf(profile.userId),
        visitorKey: visitor.visitorKey,
        source: visitor.source,
        isRobot: visitor.isRobot,
        visitId: query.v,
      })
      .catch(() => null);
    return { ...profile, visitId: visit?.visitId ?? null };
  }
}

/** The visitor, as much of them as is ever kept: a hash, where they came from, and whether they are a person. */
function whoIsVisiting(req: Request) {
  const forwarded = req.headers['x-forwarded-for'];
  const ip =
    (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0] ??
    req.ip;
  return {
    isRobot: isRobotVisit({
      userAgent: req.headers['user-agent'],
      purpose: req.headers['purpose']?.toString(),
      secPurpose: req.headers['sec-purpose']?.toString(),
    }),
    visitorKey: visitorKeyOf(
      ip?.trim(),
      req.headers['user-agent'],
      process.env.PROFILE_VISIT_SALT ?? 'supeer-profile-visit',
    ),
    source: visitSourceOf(
      req.headers.referer ?? req.headers.referrer?.toString(),
    ),
  };
}
