import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  DEFAULT_COMMISSION_PERCENT,
  readPlatformOrderCommission,
} from '../orders/orders.helpers';
export { readPartnerDueLimit } from '../../common/partner-eligibility';
import { readPartnerDueLimit } from '../../common/partner-eligibility';

const SETTINGS_ID = 'default';

export interface PartnerOrderChargeSetting {
  enabled: boolean;
  /** Percent (10 = 10%). */
  rate: number;
}

type SettingsReader = {
  platformSetting: {
    findUnique: Prisma.TransactionClient['platformSetting']['findUnique'];
  };
};

/**
 * The platform's charge on an order a partner creates for their own client: the admin's one rule for every
 * partner. With no settings row yet it is on at the default percent (10%).
 */
export async function readPartnerOrderCharge(
  client: SettingsReader,
): Promise<PartnerOrderChargeSetting> {
  const row = await client.platformSetting.findUnique({
    where: { id: SETTINGS_ID },
  });
  return row
    ? {
        enabled: row.partnerOrderChargeEnabled,
        rate: Number(row.partnerOrderChargeRate),
      }
    : { enabled: true, rate: DEFAULT_COMMISSION_PERCENT };
}

/** The percent a partner-created order is charged at: 0 while the charge is off. */
export function partnerOrderChargePercent(
  setting: PartnerOrderChargeSetting,
): number {
  return setting.enabled ? setting.rate : 0;
}

/**
 * The charge on an order this partner creates for their own client: their own percent if an admin set one on
 * their details, else the admin's one rule for every partner (0 while it is off).
 */
export async function ownOrderChargePercentFor(
  client: SettingsReader & {
    partnerProfile: {
      findUnique: Prisma.TransactionClient['partnerProfile']['findUnique'];
    };
  },
  partnerId: string,
): Promise<number> {
  const partner = await client.partnerProfile.findUnique({
    where: { id: partnerId },
    select: { ownOrderChargeRate: true },
  });
  if (
    partner?.ownOrderChargeRate !== null &&
    partner?.ownOrderChargeRate !== undefined
  )
    return Number(partner.ownOrderChargeRate);
  return partnerOrderChargePercent(await readPartnerOrderCharge(client));
}

@Injectable()
export class PlatformSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  getPartnerOrderCharge() {
    return readPartnerOrderCharge(this.prisma);
  }

  /** Applies to orders created from now on; a running order keeps the percent it was created with. */
  async setPartnerOrderCharge(
    setting: PartnerOrderChargeSetting,
    adminId: string,
  ): Promise<PartnerOrderChargeSetting> {
    const data = {
      partnerOrderChargeEnabled: setting.enabled,
      partnerOrderChargeRate: setting.rate,
      updatedById: adminId,
    };
    const row = await this.prisma.platformSetting.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, ...data },
      update: data,
    });
    return {
      enabled: row.partnerOrderChargeEnabled,
      rate: Number(row.partnerOrderChargeRate),
    };
  }

  getPartnerDueLimit() {
    return readPartnerDueLimit(this.prisma).then((limit) => ({ limit }));
  }

  /**
   * How much a partner may owe and still accept work, for every partner without a limit of their own. It takes
   * effect the next time somebody tries to accept; nothing already running is touched.
   */
  async setPartnerDueLimit(limit: number, adminId: string) {
    const data = { partnerDueLimit: limit, updatedById: adminId };
    const row = await this.prisma.platformSetting.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, ...data },
      update: data,
    });
    return { limit: Number(row.partnerDueLimit) };
  }

  getPlatformOrderCommission() {
    return readPlatformOrderCommission(this.prisma).then((rate) => ({ rate }));
  }

  /**
   * The global commission on orders from the platform, for every partner without their own rate (new partners).
   * Partners with their own rate keep it; new orders only, running orders keep their percent.
   */
  async setPlatformOrderCommission(rate: number, adminId: string) {
    const data = { platformOrderCommissionRate: rate, updatedById: adminId };
    const row = await this.prisma.platformSetting.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, ...data },
      update: data,
    });
    return { rate: Number(row.platformOrderCommissionRate) };
  }
}
