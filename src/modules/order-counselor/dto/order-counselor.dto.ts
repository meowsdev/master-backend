import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class HandoverOrderDto {
  @IsUUID()
  counselorId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class SetCounselorPausedDto {
  @IsBoolean()
  isPaused!: boolean;
}
