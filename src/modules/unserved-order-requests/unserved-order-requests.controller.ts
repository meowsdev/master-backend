import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ORDER_STAFF_ROLES } from '../auth/role-policy';
import {
  UnservedOrderRequestListQueryDto,
  UpdateUnservedOrderRequestDto,
} from './dto/update-unserved-order-request.dto';
import { UnservedOrderRequestsService } from './unserved-order-requests.service';

type AuthenticatedRequest = Request & { user: { id: string } };

/** Staff: orders no provider could take (area not covered), to follow up with the customer. */
@ApiTags('Unserved order requests')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(...ORDER_STAFF_ROLES)
@Controller('admin/unserved-order-requests')
export class UnservedOrderRequestsController {
  constructor(private readonly requests: UnservedOrderRequestsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Staff: orders no provider covered (newest first), optionally by status',
  })
  list(@Query() query: UnservedOrderRequestListQueryDto) {
    return this.requests.list(query.status);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Staff: mark a request NOTIFIED / CLOSED / OPEN, or write a note',
  })
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateUnservedOrderRequestDto,
  ) {
    return this.requests.update(id, req.user.id, dto);
  }
}
