import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class CreateClientRetentionDto {
  @ApiProperty({
    format: 'uuid',
    example: '6e7f4f75-d1dc-49eb-90ad-854d8fe363d0',
  })
  @IsUUID()
  partnerId!: string;

  @ApiProperty({
    format: 'uuid',
    example: '87af2a7b-8d14-4f6e-a2d9-469d5f51855e',
  })
  @IsUUID()
  clientId!: string;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  isChatActive?: boolean;

  @ApiPropertyOptional({
    example: 'Client requested to stop chat',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  removedReason?: string;
}

export class UpdateClientRetentionDto {
  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isChatActive?: boolean;

  @ApiPropertyOptional({
    example: 'Client requested to stop chat',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  removedReason?: string;
}
