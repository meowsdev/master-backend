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
import {
  CreateClientRetentionDto,
  UpdateClientRetentionDto,
} from './dto/client-retention.dto';
import { ClientRetentionService } from './client-retention.service';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Client Retention')
@Auth()
@Controller('client-retention')
export class ClientRetentionController {
  constructor(
    private readonly clientRetentionService: ClientRetentionService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create or reactivate client retention' })
  create(@Body() data: CreateClientRetentionDto) {
    return this.clientRetentionService.create(data);
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get all client retentions' })
  findAll() {
    return this.clientRetentionService.findAll();
  }

  @Get('partner/:partnerId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get client retentions by partner profile' })
  findByPartner(@Param('partnerId', new ParseUUIDPipe()) partnerId: string) {
    return this.clientRetentionService.findByPartner(partnerId);
  }

  @Get('client/:clientId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get client retentions by client profile' })
  findByClient(@Param('clientId', new ParseUUIDPipe()) clientId: string) {
    return this.clientRetentionService.findByClient(clientId);
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get client retention by id' })
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.clientRetentionService.findOne(id);
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update client retention' })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: UpdateClientRetentionDto,
  ) {
    return this.clientRetentionService.update(id, data);
  }

  @Patch(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate client retention' })
  deactivate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() data: UpdateClientRetentionDto,
  ) {
    return this.clientRetentionService.deactivate(id, data.removedReason);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete client retention' })
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.clientRetentionService.remove(id);
  }
}
