import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { SetServiceAreasDto } from './dto/set-service-areas.dto';
import { PartnerServiceAreasService } from './partner-service-areas.service';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Partner service areas')
@Auth()
// A client or specialist applying to be a partner on the same number chooses their areas in the KYC too (they need
// a partner side for that, which POST /partner-kyc/apply gives; without one the service answers 404). A specialist
// may apply as well (owner, 2026-12-17), and was answered 403 here while filling in step 3.
@Roles(UserRole.PARTNER, UserRole.CLIENT, UserRole.SPECIALIST)
@Controller('partners/me/service-areas')
export class PartnerServiceAreasController {
  constructor(private readonly areas: PartnerServiceAreasService) {}

  @Get()
  @ApiOperation({ summary: 'The upazilas I take orders in' })
  list(@Req() req: { user: { id: string } }) {
    return this.areas.list(req.user.id);
  }

  @Put()
  @ApiOperation({ summary: 'Replace the upazilas I take orders in' })
  replace(
    @Req() req: { user: { id: string } },
    @Body() dto: SetServiceAreasDto,
  ) {
    return this.areas.replace(req.user.id, dto.areas);
  }
}
