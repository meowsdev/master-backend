import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class SitePageSectionDto {
  @ApiProperty({ example: 'Information We Collect' })
  @IsString()
  @MaxLength(200)
  heading!: string;

  @ApiProperty({
    example:
      'We collect your name, phone number and address only to process orders.',
  })
  @IsString()
  @MaxLength(10000)
  body!: string;
}

export class SitePageContactDto {
  @ApiProperty() @IsString() @MaxLength(500) address!: string;
  @ApiProperty() @IsString() @MaxLength(50) phone!: string;
  @ApiProperty() @IsString() @MaxLength(200) email!: string;
  @ApiProperty() @IsString() @MaxLength(300) hours!: string;
}

/** Admin: the whole page as it should read. */
export class SaveSitePageDto {
  @ApiProperty({ example: 'About Us' })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiProperty({ example: 'Welcome to supeer.app ...' })
  @IsString()
  @MaxLength(10000)
  intro!: string;

  @ApiProperty({ type: [SitePageSectionDto] })
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => SitePageSectionDto)
  sections!: SitePageSectionDto[];

  @ApiPropertyOptional({
    type: SitePageContactDto,
    description: 'Contact Us only',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SitePageContactDto)
  contact?: SitePageContactDto;
}
