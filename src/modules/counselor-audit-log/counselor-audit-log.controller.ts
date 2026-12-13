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
  } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CounselorAuditLogService } from './counselor-audit-log.service';
import {
  CreateCounselorAuditLogDto,
  UpdateCounselorAuditLogDto,
} from './dto/counselor-audit-log.dto';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Counselor Audit Log')
@Auth()
@Controller('counselor-audit-log')
export class CounselorAuditLogController {
  constructor(
    private readonly counselorAuditLogService: CounselorAuditLogService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create counselor audit log' })
  create(@Body() data: CreateCounselorAuditLogDto) {
    return this.counselorAuditLogService.create(data);
  }

  @Get()
  findAll() {
    return this.counselorAuditLogService.findAll();
  }

  @Get('counselor/:counselorId')
  findByCounselor(
    @Param('counselorId', new ParseUUIDPipe()) counselorId: string,
  ) {
    return this.counselorAuditLogService.findByCounselor(counselorId);
  }

  @Get('session/:sessionId')
  findBySession(@Param('sessionId', new ParseUUIDPipe()) sessionId: string) {
    return this.counselorAuditLogService.findBySession(sessionId);
  }

  @Get(':id')
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.counselorAuditLogService.findOne(id);
  }

  @Patch(':id')
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: UpdateCounselorAuditLogDto,
  ) {
    return this.counselorAuditLogService.update(id, data);
  }

  @Delete(':id')
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.counselorAuditLogService.remove(id);
  }
}
