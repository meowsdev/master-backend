import {
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateIf,
} from 'class-validator';

/** The admin's edit of the company profile. A field left out stays as it is; an empty string clears it. */
export class UpdateCompanyProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  tagline?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  bio?: string;

  /** An address from the image upload, or an empty string to remove the logo. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @ValidateIf((dto: UpdateCompanyProfileDto) => dto.logoUrl !== '')
  @IsUrl(
    {
      require_tld: false,
      require_protocol: true,
      protocols: ['http', 'https'],
    },
    { message: 'Logo must be an uploaded image address' },
  )
  logoUrl?: string;

  /**
   * The Support drawer's sections (numbers, why choose us, how it works, stories, app, hotline). Sent whole; the
   * server keeps only what fits (company-showcase.ts: cleanShowcase), so a field left out of it is cleared.
   */
  @IsOptional()
  @IsObject()
  showcase?: Record<string, unknown>;
}
