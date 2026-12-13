import { IsUUID, ValidateIf } from 'class-validator';

export class SetOrderSpecialistDto {
  /** A specialist profile id, or null to take the specialist off the order. */
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  specialistId!: string | null;
}
