import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/** A link may be this long; a drive link with a long file id still fits. */
export const MAX_DELIVERY_LINK = 500;

export class AddOrderDeliveryDto {
  /** The finished work's link: Google Drive, Dropbox, a document, a repository... */
  @ApiProperty({ example: 'https://drive.google.com/file/d/abc123/view' })
  @IsString()
  @MinLength(8)
  @MaxLength(MAX_DELIVERY_LINK)
  link!: string;

  /** What was delivered, in the partner's own words. */
  @ApiPropertyOptional({
    example: 'The logo source files and the PNG have been delivered.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
