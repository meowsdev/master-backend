import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPhoneNumber,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

/** Admin creates a technician account (a technician never signs themselves up). */
export class AdminCreateTechnicianDto {
  @ApiProperty({ example: '+8801700000000', description: 'Technician phone number with country code' })
  @IsString()
  @IsPhoneNumber()
  mobileNumber!: string;

  @ApiProperty({ example: 'Rahim Uddin' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    example: '4d2d7c40-9f10-4a94-9c44-4cc3fbb81f67',
    description: 'Provider agency the technician works under',
  })
  @IsOptional()
  @IsUUID()
  providerAgencyId?: string;

  /**
   * The rest of what the admin's / counselor's Add technician form asks for (owner, 2026-12-10): where they live
   * (district and upazila together), their workshop / home address, and the services they are expert in. All
   * optional here, so older clients and the provider's own team form keep working.
   */
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  districtId?: number;

  @ApiPropertyOptional({ example: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  upazilaId?: number;

  /** Workshop or home address; saved as their default address. */
  @ApiPropertyOptional({ example: 'House 12, Road 3, Mirpur' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  /** Expertise: the sub-services they work in (the same list a provider's skills come from). */
  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  serviceIds?: string[];
}

/** A provider adds a technician to their own team. The agency is always the provider themselves. */
export class ProviderAddTechnicianDto {
  @ApiProperty({ example: '+8801700000000', description: 'Technician phone number with country code' })
  @IsString()
  @IsPhoneNumber()
  mobileNumber!: string;

  @ApiProperty({ example: 'Rahim Uddin' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;
}

/** Admin attaches a technician to a provider agency, or detaches with null. */
export class AssignTechnicianAgencyDto {
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    example: '4d2d7c40-9f10-4a94-9c44-4cc3fbb81f67',
  })
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  providerAgencyId!: string | null;
}

/** The only thing a technician may change about their own profile. */
export class UpdateMyTechnicianLocationDto {
  @ApiPropertyOptional({ example: 23.7465, minimum: -90, maximum: 90 })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  currentLat?: number;

  @ApiPropertyOptional({ example: 90.376, minimum: -180, maximum: 180 })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  currentLong?: number;
}
