import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxDate,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { DAY_MS } from '../../../common/time';

export const REVIEW_SOURCES = ['PLAY_STORE', 'APP_STORE'] as const;
export type ReviewSource = (typeof REVIEW_SOURCES)[number];

/** A store review the admin copies in: who wrote it, their picture, the stars, the words, when and on which store. */
export class CreateCompanyReviewDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  reviewerName!: string;

  /** An address from the image upload, or an empty string for no picture. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @ValidateIf((dto: CreateCompanyReviewDto) => dto.reviewerPhotoUrl !== '')
  @IsUrl(
    {
      require_tld: false,
      require_protocol: true,
      protocols: ['http', 'https'],
    },
    { message: 'Photo must be an uploaded image address' },
  )
  reviewerPhotoUrl?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  text!: string;

  @IsIn(REVIEW_SOURCES)
  source!: ReviewSource;

  /** When it was posted on the store; not in the future. */
  @Type(() => Date)
  @IsDate()
  @MaxDate(() => new Date(Date.now() + DAY_MS), {
    message: 'Review date cannot be in the future',
  })
  reviewedAt!: Date;
}

export class UpdateCompanyReviewDto extends PartialType(
  CreateCompanyReviewDto,
) {}
