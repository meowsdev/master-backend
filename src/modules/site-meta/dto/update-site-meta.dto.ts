import { applyDecorators } from '@nestjs/common';
import {
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateIf,
} from 'class-validator';

/**
 * A picture the admin uploaded, or an empty string to go back to the built-in one. The same four rules the company
 * logo already uses (UpdateCompanyProfileDto): written once here because two pictures need them.
 */
const UploadedPicture = (field: string, what: string) =>
  applyDecorators(
    IsOptional(),
    IsString(),
    MaxLength(500),
    ValidateIf((dto: Record<string, unknown>) => dto[field] !== ''),
    IsUrl(
      {
        require_tld: false,
        require_protocol: true,
        protocols: ['http', 'https'],
      },
      { message: `${what} must be an uploaded image address` },
    ),
  );

/** The admin's edit of what a shared link shows. A field left out stays as it is; an empty string clears it. */
export class UpdateSiteMetaDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  shareTitle?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  shareDescription?: string;

  @UploadedPicture('shareImageUrl', 'The share picture')
  shareImageUrl?: string;

  @UploadedPicture('faviconUrl', 'The tab icon')
  faviconUrl?: string;
}
