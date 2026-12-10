import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  RequestTimeExtensionDto,
  ResolveArrivalDisputeDto,
  RespondTimeExtensionDto,
} from './dto/order-timing.dto';
import { OrderTimingService } from './order-timing.service';

interface AuthenticatedRequest {
  user: { id: string; role: UserRole };
}

@ApiTags('Order timing')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrderTimingController {
  constructor(private readonly timing: OrderTimingService) {}

  @Post(':orderId/arrived')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Provider / technician: arrived, work started (the work deadline counts from now)',
  })
  markArrived(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.timing.markArrived(orderId, req.user);
  }

  @Post(':orderId/arrival-dispute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Customer: the provider marked arrival but did not come (an admin decides)',
  })
  disputeArrival(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.timing.disputeArrival(orderId, req.user);
  }

  @Patch(':orderId/arrival-dispute')
  @ApiOperation({ summary: 'ADMIN / MANAGER: decide a "did not come" report' })
  resolveArrivalDispute(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: ResolveArrivalDisputeDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.timing.resolveArrivalDispute(orderId, dto.confirmed, req.user);
  }

  @Post(':orderId/time-extensions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Provider / technician: ask the customer for more time to arrive or to finish, before the deadline',
  })
  requestExtension(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() dto: RequestTimeExtensionDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.timing.requestExtension(orderId, dto, req.user);
  }

  @Get(':orderId/time-extensions')
  @ApiOperation({
    summary:
      "An order's requests for more time (its customer, provider, technician and staff)",
  })
  listExtensions(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.timing.listExtensions(orderId, req.user);
  }

  @Patch('time-extensions/:extensionId')
  @ApiOperation({
    summary: 'Customer (or admin): accept or decline a request for more time',
  })
  respondExtension(
    @Param('extensionId', new ParseUUIDPipe()) extensionId: string,
    @Body() dto: RespondTimeExtensionDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.timing.respondExtension(extensionId, dto.accept, req.user);
  }
}

@ApiTags('Order timing')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.MANAGER)
@CounselorMay('canViewLevels')
@Controller('admin/punctuality')
export class AdminPunctualityController {
  constructor(private readonly timing: OrderTimingService) {}

  @Get('watch-list')
  @ApiOperation({
    summary: 'ADMIN: providers often late in the last 30 days, worst first',
  })
  watchList() {
    return this.timing.watchList();
  }

  @Get('providers/:userId')
  @ApiOperation({
    summary:
      "ADMIN: a provider's punctuality over the last 60 days (by their account id), with their recent late orders",
  })
  providerReport(@Param('userId', new ParseUUIDPipe()) userId: string) {
    return this.timing.providerReport(userId);
  }
}
