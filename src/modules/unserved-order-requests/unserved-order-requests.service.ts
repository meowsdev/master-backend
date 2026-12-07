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

  /**
   * Saves the request. Never throws: the customer is told "not covered" either way. Returns its id, or null.
   * The same customer asking again for the same service in the same area (pressing the button again) while their
   * request is still OPEN gets that request back, brought up to date, never a second copy (owner, 2026-12-07). A
   * different service or area is a new request.
   */
  async record(draft: UnservedOrderDraft): Promise<string | null> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // One at a time per customer, so a fast double press cannot slip two copies in.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`unserved:${draft.customerUserId}`}))`;
        const details = this.detailsOf(draft);
        const same = await tx.unservedOrderRequest.findFirst({
          where: {
            customerUserId: draft.customerUserId,
            status: 'OPEN',
            districtId: draft.districtId,
            upazilaId: draft.upazilaId,
            ...(draft.serviceId
              ? { serviceId: draft.serviceId }
              : { serviceId: null, serviceName: details.serviceName }),
          },
          orderBy: { createdAt: 'desc' },
          select: { id: true },
        });
        if (same) {
          await tx.unservedOrderRequest.update({
            where: { id: same.id },
            data: details,
          });
          return same.id;
        }
        const row = await tx.unservedOrderRequest.create({
          data: {
            customerUserId: draft.customerUserId,
            districtId: draft.districtId,
            upazilaId: draft.upazilaId,
            serviceId: draft.serviceId ?? null,
            ...details,
          },
          select: { id: true },
        });
        return row.id;
      });
    } catch (error) {
      this.logger.warn(
        `Unserved order request not saved: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /** What a request asked for; the latest press wins when the same request comes again. */
  private detailsOf(draft: UnservedOrderDraft) {
    return {
      createdByRole: draft.createdByRole,
      createdById: draft.createdById ?? null,
      categoryId: draft.categoryId ?? null,
      serviceName: draft.serviceName.slice(0, 200),
      addressDetail: draft.addressDetail?.trim() || null,
      scheduledDate: draft.scheduledDate
        ? new Date(`${draft.scheduledDate}T00:00:00.000Z`)
        : null,
      timeSlot: draft.timeSlot ?? null,
      description: draft.description?.trim() || null,
      lines: (draft.lines ?? []) as Prisma.InputJsonValue,
      totalAmount: draft.totalAmount ?? null,
    };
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
    // The row's picture: the service's own photo, else its main service's icon (emoji or picture).
    const serviceIds = [
      ...new Set(
        rows
          .map((row) => row.serviceId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const services = serviceIds.length
      ? await this.prisma.service.findMany({
          where: { id: { in: serviceIds } },
          select: { id: true, imageUrl: true, categoryId: true },
        })
      : [];
    const serviceById = new Map(
      services.map((service) => [service.id, service]),
    );
    const categoryIds = [
      ...new Set(
        [
          ...rows.map((row) => row.categoryId),
          ...services.map((service) => service.categoryId),
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    const categories = categoryIds.length
      ? await this.prisma.serviceCategory.findMany({
          where: { id: { in: categoryIds } },
          select: { id: true, iconUrl: true, imageUrl: true },
        })
      : [];
    const categoryById = new Map(
      categories.map((category) => [category.id, category]),
    );
    const pictureOf = (row: {
      serviceId: string | null;
      categoryId: string | null;
    }) => {
      const service = row.serviceId
        ? serviceById.get(row.serviceId)
        : undefined;
      const category = categoryById.get(
        row.categoryId ?? service?.categoryId ?? '',
      );
      return (
        service?.imageUrl || category?.iconUrl || category?.imageUrl || null
      );
    };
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
        /** The service's photo, or its main service's icon (an emoji or a picture link); null: none. */
        servicePicture: pictureOf(row),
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
