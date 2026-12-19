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

/** Admin creates a specialist account (a specialist never signs themselves up). */
export class AdminCreateSpecialistDto {
  @ApiProperty({
    example: '+8801700000000',
    description: 'Specialist phone number with country code',
  })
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
    description: 'Partner agency the specialist works under',
  })
  @IsOptional()
  @IsUUID()
  partnerAgencyId?: string;

  /**
   * The rest of what the admin's / counselor's Add specialist form asks for (owner, 2026-12-10): where they live
   * (district and upazila together), their workshop / home address, and the services they are expert in. All
   * optional here, so older clients and the partner's own team form keep working.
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

  /** Expertise: the sub-services they work in (the same list a partner's skills come from). */
  @ApiPropertyOptional({ type: [String], format: 'uuid' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  serviceIds?: string[];
}

/** A partner adds a specialist to their own team. The agency is always the partner themselves. */
export class PartnerAddSpecialistDto {
  @ApiProperty({
    example: '+8801700000000',
    description: 'Specialist phone number with country code',
  })
  @IsString()
  @IsPhoneNumber()
  mobileNumber!: string;

  @ApiProperty({ example: 'Rahim Uddin' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;
}

/** Admin attaches a specialist to a partner agency, or detaches with null. */
export class AssignSpecialistAgencyDto {
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    example: '4d2d7c40-9f10-4a94-9c44-4cc3fbb81f67',
  })
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  partnerAgencyId!: string | null;
}

/** The only thing a specialist may change about their own profile. */
export class UpdateMySpecialistLocationDto {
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
