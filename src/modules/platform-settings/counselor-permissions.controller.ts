import { Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CounselorPermissionsService } from './counselor-permissions.service';

@ApiTags('Counselor permissions')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('admin/counselor-permissions')
export class CounselorPermissionsController {
  constructor(private readonly permissions: CounselorPermissionsService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.COUNSELOR)
  @ApiOperation({
    summary:
      'ADMIN, COUNSELOR: what counselors may do (a fixed set; a counselor reads their own)',
  })
  get() {
    return this.permissions.get();
  }

  @Put()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'ADMIN: no longer changes anything (counselor permissions are fixed); returns the fixed set',
  })
  // An older page's switches (the body) are ignored.
  update() {
    return this.permissions.update();
  }
}
