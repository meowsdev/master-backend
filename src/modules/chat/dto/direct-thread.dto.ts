import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

/** Opening the client's own thread with one partner from the Inbox (owner, 2026-12-31). */
export class OpenDirectThreadDto {
  @ApiProperty({ format: 'uuid', description: "The partner's user id" })
  @IsUUID()
  partnerId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The service the client was filtering by. Left out, the thread is filed under the first skill this partner offers.',
  })
  @IsOptional()
  @IsUUID()
  serviceId?: string;
}
