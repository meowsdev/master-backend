import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsPhoneNumber,
  IsString,
  MaxLength,
} from 'class-validator';

const STAFF_ROLES = ['MANAGER', 'SUPPORT', 'HR', 'COUNSELOR'] as const;
export type GrantableStaffRole = (typeof STAFF_ROLES)[number];

/** A position change may also make someone an admin (owner, 2026-12-08). Adding a new number still gives staff only. */
const ASSIGNABLE_ROLES = ['ADMIN', ...STAFF_ROLES] as const;
export type AssignableStaffRole = (typeof ASSIGNABLE_ROLES)[number];

/** Admin adds an office staff member: their number (they sign in with OTP on it), name and position. */
export class CreateStaffDto {
  @ApiProperty({ example: '+8801712345678' })
  @IsString()
  @IsPhoneNumber()
  mobileNumber!: string;

  @ApiProperty({ example: 'Rahim Uddin' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiProperty({ enum: STAFF_ROLES })
  @IsIn(STAFF_ROLES)
  role!: GrantableStaffRole;
}

/** Admin changes another office account's position (admin included), or turns it off / on. */
export class UpdateStaffDto {
  @ApiPropertyOptional({ enum: ASSIGNABLE_ROLES })
  @IsOptional()
  @IsIn(ASSIGNABLE_ROLES)
  role?: AssignableStaffRole;

  @ApiPropertyOptional({
    enum: ['ACTIVE', 'SUSPENDED'],
    description: 'SUSPENDED signs them out and keeps them out',
  })
  @IsOptional()
  @IsIn(['ACTIVE', 'SUSPENDED'])
  status?: 'ACTIVE' | 'SUSPENDED';
}
