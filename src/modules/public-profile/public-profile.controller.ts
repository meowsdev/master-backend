import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Req,
  } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PublicProfileService } from './public-profile.service';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Public profile')
@Auth()
@Controller('public-profile')
export class PublicProfileController {
  constructor(private readonly profiles: PublicProfileService) {}

  @Get(':userId')
  @ApiOperation({
    summary:
      "One chat member's profile (name, rating, services, areas), for people who share an order with them, and staff",
  })
  get(
    @Req() req: { user: { id: string; role: string } },
    @Param('userId', new ParseUUIDPipe()) userId: string,
  ) {
    return this.profiles.get(req.user, userId);
  }
}
