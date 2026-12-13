import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
  } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ORDER_STAFF_ROLES } from '../auth/role-policy';
import {
  UnservedOrderRequestListQueryDto,
  UpdateUnservedOrderRequestDto,
} from './dto/update-unserved-order-request.dto';
import { UnservedOrderRequestsService } from './unserved-order-requests.service';
import { Auth } from '../auth/decorators/auth.decorator';

type AuthenticatedRequest = Request & { user: { id: string } };

/** Staff: orders no provider could take (area not covered), to follow up with the customer. */
@ApiTags('Unserved order requests')
@Auth([...ORDER_STAFF_ROLES])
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
