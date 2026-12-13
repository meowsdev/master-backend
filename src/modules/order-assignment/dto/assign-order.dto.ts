import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateIf,
} from 'class-validator';

/** OFFER: the partner may accept or decline. ASSIGN: the order is theirs at once. */
export const ASSIGNMENT_MODES = ['OFFER', 'ASSIGN'] as const;
export type AssignmentMode = (typeof ASSIGNMENT_MODES)[number];

export class AssignOrderDto {
  /**
   * A partner profile id (not a user id), as in the assignable-partners list. Needed for ASSIGN only: an OFFER goes
   * out the system's way (the next group of partners at a time), so a partner sent with it is ignored.
   */
  @ValidateIf(
    (dto: AssignOrderDto) =>
      dto.mode === 'ASSIGN' || dto.partnerId !== undefined,
  )
  @IsUUID()
  partnerId?: string;

  @IsIn(ASSIGNMENT_MODES)
  mode!: AssignmentMode;

  /**
   * The visit's day and time slot. Required for an Unassigned (held) order, which has no visit yet: staff choose it
   * with the client when sending it on. Optional otherwise (the order keeps the client's choice).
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

/** A new follow-up time for an Unassigned (held) order: when staff will talk to the client next. */
export class OrderFollowUpDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' })
  date!: string;

  @IsString()
  slot!: string;
}
