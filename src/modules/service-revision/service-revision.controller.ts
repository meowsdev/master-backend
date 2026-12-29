import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import {
  CreateServiceRevisionDto,
  PostRevisionFeedbackeDto,
  SetRevisionAllowanceDto,
  UpdateServiceRevisionDto,
} from './dto/service-revision.dto';
import { ServiceRevisionService } from './service-revision.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Service Revision')
@Auth()
@Controller('service-revision')
export class ServiceRevisionController {
  constructor(
    private readonly serviceRevisionService: ServiceRevisionService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Send a completed order back for revision (7-day warranty). Client of the order or admin.',
  })
  create(
    @Body() data: CreateServiceRevisionDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.serviceRevisionService.create(data, req.user);
  }

  @CounselorMay('canSendToRevision')
  @Get()
  @Roles(UserRole.ADMIN)
  findAll() {
    return this.serviceRevisionService.findAll();
  }

  @Get('order/:orderId')
  findByOrder(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.serviceRevisionService.findByOrder(orderId, req.user);
  }

  @CounselorMay('canSendToRevision')
  @Patch('order/:orderId/allowance')
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      'Give one digital order more free revisions (counselor or admin). It can only go up.',
  })
  setAllowance(
    @Param('orderId', new ParseUUIDPipe()) orderId: string,
    @Body() data: SetRevisionAllowanceDto,
  ) {
    return this.serviceRevisionService.setAllowance(
      orderId,
      data.allowance,
      data.reason,
    );
  }

  @Get(':id')
  findOne(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.serviceRevisionService.findOne(id, req.user);
  }

  @CounselorMay('canSendToRevision')
  @Patch(':id')
  @Roles(UserRole.ADMIN)
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: UpdateServiceRevisionDto,
  ) {
    return this.serviceRevisionService.update(id, data);
  }

  @CounselorMay('canSendToRevision')
  @Delete(':id')
  @Roles(UserRole.ADMIN)
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.serviceRevisionService.remove(id);
  }

  @Post(':id/feedback')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Submit post-revision feedback (Continue with partner: Yes/No)',
  })
  postFeedback(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: PostRevisionFeedbackeDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.serviceRevisionService.postRevisionFeedback(
      id,
      data.continueWithPartner,
      req.user,
    );
  }
}
