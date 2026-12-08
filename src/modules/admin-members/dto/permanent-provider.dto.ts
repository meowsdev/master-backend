import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateIf } from 'class-validator';

/*
 * An admin sets up a provider fully (owner, 2026-12-09, mainly company employees: docs/permanent-providers.md).
 * Areas use the provider's own DTO (SetServiceAreasDto); these are the rest.
 */

/** Name, shop / company name and home area. A field left out stays as it is. */
export class AdminProviderProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  /** null clears it. */
  @IsOptional()
  @ValidateIf((_dto, value) => value !== null)
  @IsString()
  @MaxLength(120)
  companyName?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  districtId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  upazilaId?: number;
}

/** The services (skills) this provider works in; replaces the whole set. */
export class AdminProviderSkillsDto {
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  serviceIds!: string[];
}
