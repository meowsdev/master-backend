import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CounselorPermissions,
  counselorPermissionsSnapshot,
  setCounselorPermissionsCache,
  toCounselorPermissions,
} from '../auth/counselor-permissions';

const SETTINGS_ID = 'default';
/** Another server instance's save reaches this one within this time. */
const REFRESH_MS = 15_000;

/*
 * The admin's switches for the COUNSELOR role. Kept in the in-memory cache (auth/counselor-permissions.ts) that every
 * check reads: loaded at start-up, refreshed every few seconds, and replaced at once on save. If the database cannot be
 * read, the last known switches stay (all off before the first read: fails closed).
 */
@Injectable()
export class CounselorPermissionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CounselorPermissionsService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async refresh(): Promise<CounselorPermissions> {
    try {
      const row = await this.prisma.platformSetting.findUnique({ where: { id: SETTINGS_ID }, select: { counselorPermissions: true } });
      setCounselorPermissionsCache(toCounselorPermissions(row?.counselorPermissions));
    } catch (error) {
      this.logger.warn(`Counselor permissions not refreshed: ${(error as Error).message}`);
    }
    return counselorPermissionsSnapshot();
  }

  get(): CounselorPermissions {
    return counselorPermissionsSnapshot();
  }

  /** Saves only the switches sent; the rest keep their value. Takes effect at once. */
  async update(changes: Partial<CounselorPermissions>, adminId: string): Promise<CounselorPermissions> {
    // Only the switches actually sent. The validated DTO also carries every other key as undefined (class fields), and
    // spreading those would turn every other switch off.
    const sent = Object.fromEntries(Object.entries(changes ?? {}).filter(([, value]) => typeof value === 'boolean'));
    const next = toCounselorPermissions({ ...(await this.refresh()), ...sent });
    const data = { counselorPermissions: next as unknown as Prisma.InputJsonValue, updatedById: adminId };
    await this.prisma.platformSetting.upsert({ where: { id: SETTINGS_ID }, create: { id: SETTINGS_ID, ...data }, update: data });
    setCounselorPermissionsCache(next);
    return next;
  }
}
