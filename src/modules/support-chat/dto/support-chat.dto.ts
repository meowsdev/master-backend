import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class OpenSupportThreadDto {
  @IsUUID()
  memberId!: string;
}

export const SUPPORT_MESSAGE_TYPES = [
  'TEXT',
  'AUDIO',
  'IMAGE',
  'FILE',
] as const;
export type SupportMessageType = (typeof SUPPORT_MESSAGE_TYPES)[number];

/**
 * A text message (the old shape, still the default), or a voice message, photo or PDF uploaded first through
 * /uploads (voice-message, chat-image, chat-document) and sent here by its path. `text` is the caption of a photo and
 * the name of a PDF; a voice message has none.
 */
export class SendSupportMessageDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  text?: string;

  @IsOptional()
  @IsIn(SUPPORT_MESSAGE_TYPES)
  type?: SupportMessageType;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  fileUrl?: string;
}

export class SupportDirectoryQueryDto {
  @IsIn(['PARTNER', 'SPECIALIST', 'CLIENT'])
  role!: 'PARTNER' | 'SPECIALIST' | 'CLIENT';

  @IsOptional()
  @IsString()
  @MaxLength(60)
  search?: string;
}

/** Paging a thread's messages (scrolling up). Both left out: the old answer, unchanged. */
export class SupportMessagesPageDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  /** Only messages older than this one. */
  @IsOptional()
  @IsUUID()
  before?: string;
}

/** Staff taking a support thread; takeOver (admin, manager): from the staff member handling it now. */
export class ClaimSupportLockDto {
  @IsOptional()
  @IsBoolean()
  takeOver?: boolean;
}
