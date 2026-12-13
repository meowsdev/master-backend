import { Type } from 'class-transformer';
import { IsDate, IsInt, IsOptional, Max, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Optional cursor paging for a list endpoint, shared so new lists get it for free.
 *
 * 119 of the backend's 168 `findMany` calls have no `take`. Most are harmlessly small, but the order
 * lists are not: `findAllForStaff` reads every order ever placed, with 14 relations each.
 *
 * Deliberately opt-in. Send nothing and the endpoint answers exactly as it always has — the same array,
 * unbounded — so no existing client changes. A caller that sends `limit` gets that many, newest first,
 * and passes the oldest `createdAt` it received back as `cursor` for the next page.
 */
export class PageQueryDto {
  /** How many to return. Left out: no limit, the old behaviour. */
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 500,
    description: 'Omit for no limit',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;

  /** Only items older than this moment: the `createdAt` of the last one already shown. */
  @ApiPropertyOptional({
    description: 'createdAt of the last item already shown',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  cursor?: Date;
}

/**
 * A safety net the owner can pull without a deploy: `ORDER_LIST_MAX=200` caps every order list at 200
 * even for a client that sends no `limit`. Unset (the default) means no cap, so nothing changes.
 */
export const listHardCap = (envVar: string): number | undefined => {
  const parsed = Number(process.env[envVar]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

/** What `pageArgs` hands a Prisma query. Empty when the caller asked for everything. */
export interface PrismaPage {
  take?: number;
  where?: { createdAt: { lt: Date } };
}

/** The `take` / `where` to merge into a Prisma query, or `{}` when the caller asked for everything. */
export function pageArgs(
  page: PageQueryDto | undefined,
  hardCapEnvVar?: string,
): PrismaPage {
  const cap = hardCapEnvVar ? listHardCap(hardCapEnvVar) : undefined;
  const take = page?.limit ?? cap;
  return {
    ...(take ? { take } : {}),
    ...(page?.cursor ? { where: { createdAt: { lt: page.cursor } } } : {}),
  };
}
