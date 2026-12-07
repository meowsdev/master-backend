import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CounselorPermissionsDto } from './dto/counselor-permissions.dto';
import { CounselorPermissionsService } from './counselor-permissions.service';

@ApiTags('Counselor permissions')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('admin/counselor-permissions')
export class CounselorPermissionsController {
  constructor(private readonly permissions: CounselorPermissionsService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.COUNSELOR)
  @ApiOperation({ summary: 'ADMIN, COUNSELOR: what counselors may do (the admin switches; a counselor reads their own)' })
  get() {
    return this.permissions.get();
  }

  @Put()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'ADMIN: switch counselor permissions on or off (only the ones sent change)' })
  update(@Body() dto: CounselorPermissionsDto, @Req() req: { user: { id: string } }) {
    return this.permissions.update(dto, req.user.id);
  }
}
