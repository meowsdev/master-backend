import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateIf,
} from 'class-validator';

/** OFFER: the provider may accept or decline. ASSIGN: the order is theirs at once. */
export const ASSIGNMENT_MODES = ['OFFER', 'ASSIGN'] as const;
export type AssignmentMode = (typeof ASSIGNMENT_MODES)[number];

export class AssignOrderDto {
  /**
   * A provider profile id (not a user id), as in the assignable-providers list. Needed for ASSIGN only: an OFFER goes
   * out the system's way (the next group of providers at a time), so a provider sent with it is ignored.
   */
  @ValidateIf(
    (dto: AssignOrderDto) =>
      dto.mode === 'ASSIGN' || dto.providerId !== undefined,
  )
  @IsUUID()
  providerId?: string;

  @IsIn(ASSIGNMENT_MODES)
  mode!: AssignmentMode;

  /**
   * The visit's day and time slot. Required for an Unassigned (held) order, which has no visit yet: staff choose it
   * with the customer when sending it on. Optional otherwise (the order keeps the customer's choice).
   */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'scheduledDate must be YYYY-MM-DD',
  })
  scheduledDate?: string;

  @IsOptional()
  @IsString()
  timeSlot?: string;
}

/** A new follow-up time for an Unassigned (held) order: when staff will talk to the customer next. */
export class OrderFollowUpDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' })
  date!: string;

  @IsString()
  slot!: string;
}
