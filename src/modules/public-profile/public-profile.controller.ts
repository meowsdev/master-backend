import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PublicProfileService } from './public-profile.service';

@ApiTags('Public profile')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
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
