import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { CALL_KINDS, CALL_SCOPES } from '../call.types';
import type { CallKind, CallScope } from '../call.types';

export class CallScopeDto {
  @IsIn(CALL_SCOPES)
  scope!: CallScope;

  @IsUUID()
  scopeId!: string;
}

export class CallActiveListDto {
  @IsIn(CALL_SCOPES)
  scope!: CallScope;
}

export class StartCallDto extends CallScopeDto {
  @IsOptional()
  @IsIn(CALL_KINDS)
  kind?: CallKind;
}

export class CallIdDto {
  @IsUUID()
  callId!: string;
}

export class CallSignalBodyDto {
  @IsIn(['offer', 'answer', 'candidate'])
  type!: 'offer' | 'answer' | 'candidate';

  /** An SDP offer or answer. Generous, but bounded: the socket also caps a message at 64 KB. */
  @IsOptional()
  @IsString()
  @MaxLength(60_000)
  sdp?: string;

  /** An RTCIceCandidateInit, passed through as is. */
  @IsOptional()
  @IsObject()
  candidate?: Record<string, unknown>;

  @IsOptional()
  @IsBoolean()
  fresh?: boolean;
}

export class CallSignalDto extends CallIdDto {
  /** Socket.IO ids are short random strings, not UUIDs. */
  @IsString()
  @MaxLength(64)
  toSocketId!: string;

  @ValidateNested()
  @Type(() => CallSignalBodyDto)
  signal!: CallSignalBodyDto;
}

export class CallMediaDto extends CallIdDto {
  @IsOptional()
  @IsBoolean()
  muted?: boolean;

  @IsOptional()
  @IsBoolean()
  cameraOff?: boolean;
}
