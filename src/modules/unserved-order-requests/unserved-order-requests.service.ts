import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { LocationsService } from '../locations/locations.service';

export const UNSERVED_REQUEST_STATUSES = [
  'OPEN',
  'NOTIFIED',
  'CLOSED',
] as const;
export type UnservedRequestStatus = (typeof UNSERVED_REQUEST_STATUSES)[number];

/** What an order that could not be placed asked for. */
export interface UnservedOrderDraft {
  customerUserId: string;
  createdByRole: string;
  createdById?: string | null;
  categoryId?: string | null;
  serviceId?: string | null;
  serviceName: string;
  districtId: number;
  upazilaId: number;
  addressDetail?: string | null;
  scheduledDate?: string | null;
  timeSlot?: string | null;
  description?: string | null;
  lines?: unknown[];
  totalAmount?: number | null;
}

/**
 * Orders no provider could take because nobody covers that area for that service yet. They are kept here (never as
 * orders, so dispatch, wallets and order lists are untouched) for staff to see the demand and tell the customer once
 * the area is covered.
 */
@Injectable()
export class UnservedOrderRequestsService {
  private readonly logger = new Logger(UnservedOrderRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly locations: LocationsService,
  ) {}

  /** Saves the request. Never throws: the customer is told "not covered" either way. Returns its id, or null. */
  async record(draft: UnservedOrderDraft): Promise<string | null> {
    try {
      const row = await this.prisma.unservedOrderRequest.create({
        data: {
          customerUserId: draft.customerUserId,
          createdByRole: draft.createdByRole,
          createdById: draft.createdById ?? null,
          categoryId: draft.categoryId ?? null,
          serviceId: draft.serviceId ?? null,
          serviceName: draft.serviceName.slice(0, 200),
          districtId: draft.districtId,
          upazilaId: draft.upazilaId,
          addressDetail: draft.addressDetail?.trim() || null,
          scheduledDate: draft.scheduledDate
            ? new Date(`${draft.scheduledDate}T00:00:00.000Z`)
            : null,
          timeSlot: draft.timeSlot ?? null,
          description: draft.description?.trim() || null,
          lines: (draft.lines ?? []) as Prisma.InputJsonValue,
          totalAmount: draft.totalAmount ?? null,
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      this.logger.warn(
        `Unserved order request not saved: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /** Staff list, newest first, with the customer's name and number (admins only see the number) and the place's names. */
  async list(status?: UnservedRequestStatus) {
    const rows = await this.prisma.unservedOrderRequest.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    const users = await this.prisma.user.findMany({
      where: {
        id: { in: [...new Set(rows.map((row) => row.customerUserId))] },
      },
      select: { id: true, name: true, mobileNumber: true },
    });
    const userById = new Map(users.map((user) => [user.id, user]));
    return rows.map((row) => {
      const district = this.locations
        .getDistricts()
        .find((item) => item.id === row.districtId);
      const upazila = this.locations
        .getUpazilas(row.districtId)
        .find((item) => item.id === row.upazilaId);
      const customer = userById.get(row.customerUserId);
      return {
        ...row,
        totalAmount: row.totalAmount === null ? null : Number(row.totalAmount),
        districtName: district?.name ?? null,
        upazilaName: upazila?.name ?? null,
        // Under `mobileNumber`, so ContactPrivacyInterceptor hides the number from staff who are not admins.
        customer: {
          name: customer?.name ?? null,
          mobileNumber: customer?.mobileNumber ?? null,
        },
      };
    });
  }

  /** Staff mark a request: the customer was told the area is covered (NOTIFIED), or it is done with (CLOSED). */
  async update(
    id: string,
    staffId: string,
    data: { status?: UnservedRequestStatus; adminNote?: string },
  ) {
    const existing = await this.prisma.unservedOrderRequest.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Request not found');
    return this.prisma.unservedOrderRequest.update({
      where: { id },
      data: {
        ...(data.status
          ? { status: data.status, handledById: staffId, handledAt: new Date() }
          : {}),
        ...(data.adminNote !== undefined
          ? { adminNote: data.adminNote.trim() || null }
          : {}),
      },
    });
  }
}
