import {
  IsIn,
  IsInt,
  IsOptional,
  IsPhoneNumber,
  IsString,
  MaxLength,
} from 'class-validator';

/** An admin adds a partner or a client by phone number. (Specialists have their own endpoint.) */
export class CreateMemberDto {
  @IsIn(['PARTNER', 'CLIENT'])
  role!: 'PARTNER' | 'CLIENT';

  @IsString()
  @IsPhoneNumber()
  mobileNumber!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  /** Partners only: the business name clients see. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  companyName?: string;

  /** Both or none. A partner's district and upazila also become the area they take orders in. */
  @IsOptional()
  @IsInt()
  districtId?: number;

  @IsOptional()
  @IsInt()
  upazilaId?: number;

  /**
   * Home address, saved as their default address. The admin's / counselor's Add client form asks for it (owner,
   * 2026-12-10): without an address no order can be taken. Optional here, so older clients keep working.
   */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;
}
