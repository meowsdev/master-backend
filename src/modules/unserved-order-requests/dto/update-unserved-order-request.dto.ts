import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { UNSERVED_REQUEST_STATUSES } from '../unserved-order-requests.service';
import type { UnservedRequestStatus } from '../unserved-order-requests.service';

export class UnservedOrderRequestListQueryDto {
  @ApiPropertyOptional({ enum: UNSERVED_REQUEST_STATUSES })
  @IsOptional()
  @IsIn(UNSERVED_REQUEST_STATUSES)
  status?: UnservedRequestStatus;
}

export class UpdateUnservedOrderRequestDto {
  @ApiPropertyOptional({ enum: UNSERVED_REQUEST_STATUSES })
  @IsOptional()
  @IsIn(UNSERVED_REQUEST_STATUSES)
  status?: UnservedRequestStatus;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  adminNote?: string;
}
