import { assertNoPhoneNumber } from '../../common/contact-privacy';
import { phoneLookupVariants } from '../../common/phone';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderCreator,
  OrderStatus,
  Prisma,
  PriceUnit,
  ServiceKind,
  UserRole,
  UserStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { LocationsService } from '../locations/locations.service';
import { OrderOrigin, OrdersService } from '../orders/orders.service';
import { AreaNotCoveredException } from '../orders/area-not-covered.exception';
import {
  UnservedOrderDraft,
  UnservedOrderRequestsService,
} from '../unserved-order-requests/unserved-order-requests.service';
import {
  AdminCustomOrderDto,
  QuotationOrderDto,
  AdminPlaceCartOrderDto,
  AdminPlaceOrderDto,
  ClientCustomOrderDto,
  OrderPlaceFieldsDto,
  PlaceCartOrderDto,
  PlaceOrderDto,
  QuoteCartDto,
  QuoteOrderDto,
} from './dto/place-order.dto';
import { ensureCustomService } from './custom-service';
import {
  assertQuoteHasNoPhoneNumber,
  buildQuoteItems,
} from '../order-quote/order-quote.service';
import { kycAllowsOrders } from '../partner-kyc/kyc-rules';
import { partnerBlockedReason } from '../../common/partner-eligibility';
import { readPartnerDueLimit } from '../platform-settings/platform-settings.service';
import { ensureCategoryCustomService } from '../catalog/catalog-custom';
import {
  calculateCartQuote,
  calculateQuote,
  PriceLine,
  PricedAnswer,
} from './order-pricing';
import { assertValidSchedule, dhakaToday, TIME_SLOTS } from './order-schedule';
import { slotWindow } from '../order-timing/timing-rules';
import { CatalogLevel } from '@prisma/client';

/** Only files this backend stored itself may be attached to an order. */
const UPLOAD_URL_PATTERN =
  /^\/uploads\/order-images\/[\w-]+\.(jpg|jpeg|png|webp)$/i;

/** How many units / square feet one order may cover, by how the sub-service is priced. */
const MAX_QUANTITY: Record<PriceUnit, number> = {
  FIXED: 1,
  PER_UNIT: 10,
  PER_SQFT: 10_000,
};

/**
 * Where a digital order is "done": nowhere. It has no district, upazila or address (owner, 2026-12-12), but the
 * booking detail's columns are required, so an online job is stored with no area and this one word as its address.
 * Nothing reads it as a real place: digital orders are never matched or filtered by area.
 */
const ONLINE_PLACE = { districtId: 0, upazilaId: 0, addressDetail: 'Online' };

/** District, upazila and address as the booking row stores them. */
type OrderPlace = {
  districtId: number;
  upazilaId: number;
  addressDetail: string;
};

/**
 * The free revisions a cart's options include (owner, 2026-12-29). A cart normally holds one option; when it
 * holds several, the most generous one wins, so a client is never given less than the best option they bought.
 * Null when no option names a number: the order then takes the platform default.
 */
const revisionsOf = (
  picked: { variant: { freeRevisions: number | null } }[],
) => {
  const named = picked
    .map((item) => item.variant.freeRevisions)
    .filter((value): value is number => value !== null);
  return named.length > 0 ? Math.max(...named) : null;
};

@Injectable()
export class OrderPlacementService {
  private readonly logger = new Logger(OrderPlacementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly locations: LocationsService,
    private readonly unserved: UnservedOrderRequestsService,
  ) {}

  /**
   * Creates the order; when no partner covers its area, keeps the request for staff (it is not an order) and
   * still refuses it, with the saved request's id, so the client is told we will let them know.
   */
  private async createOrder(
    create: () => ReturnType<OrdersService['create']>,
    draft: () => UnservedOrderDraft,
  ) {
    try {
      return await create();
    } catch (error) {
      if (!(error instanceof AreaNotCoveredException)) throw error;
      throw new AreaNotCoveredException(await this.unserved.record(draft()));
    }
  }

  /**
   * Public: everything the Place Order panel needs. Main services (categories)
   * with their sub-services and follow-up questions; "countable" is derived from
   * the sub-service's price unit, which admins control.
   */
  async getCatalog() {
    const categories = await this.prisma.serviceCategory.findMany({
      where: {
        level: CatalogLevel.MAIN_SERVICE,
        isActive: true,
        isDeleted: false,
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        nameBn: true,
        iconUrl: true,
        // Which of the two kinds the main service is: a digital one is booked with a deadline and no place.
        kind: true,
        services: {
          where: { isActive: true, isDeleted: false, isCustom: false },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          select: {
            id: true,
            name: true,
            nameBn: true,
            imageUrl: true,
            basePrice: true,
            priceUnit: true,
          },
        },
        questions: {
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            text: true,
            textBn: true,
            options: {
              orderBy: { sortOrder: 'asc' },
              select: {
                id: true,
                label: true,
                labelBn: true,
                unitPrice: true,
                isCountable: true,
              },
            },
          },
        },
      },
    });

    return {
      timeSlots: TIME_SLOTS,
      categories: categories.map((category) => ({
        ...category,
        services: category.services.map(({ priceUnit, ...service }) => ({
          ...service,
          priceUnit,
          isCountable: priceUnit !== PriceUnit.FIXED,
          maxQuantity: MAX_QUANTITY[priceUnit],
        })),
      })),
    };
  }

  /** Live total for the panel; same maths as the real order, nothing is saved. */
  async quote(dto: QuoteOrderDto) {
    const { quote } = await this.priceSelection(dto);
    return quote;
  }

  /**
   * An admin books on behalf of a client. The number is the client's identity: an existing client is
   * reused, a new number becomes a client account (no name needed; they can sign in later with OTP). The
   * order then goes through exactly the same pricing, area matching and dispatch as one placed in the app.
   */
  async placeOrderForClient(dto: AdminPlaceOrderDto, origin: OrderOrigin) {
    const { clientPhone, clientName, ...order } = dto;
    const clientId = await this.resolveClientForAdmin(clientPhone, clientName);
    return this.placeOrder(
      order,
      { id: clientId, role: UserRole.CLIENT },
      origin,
    );
  }

  /**
   * Who is booking for a client by phone number: a staff member (the order is dispatched as usual), or a
   * partner for their own client (the order is theirs at once, charged by the admin's partner-order rule).
   */
  async originFor(user: { id: string; role: UserRole }): Promise<OrderOrigin> {
    if (user.role === UserRole.SPECIALIST)
      return this.specialistOrigin(user.id);
    if (user.role !== UserRole.PARTNER)
      return { createdByRole: OrderCreator.ADMIN, createdById: user.id };
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId: user.id },
      select: {
        id: true,
        kycGraceUntil: true,
        isAutoVerified: true,
        kyc: { select: { status: true } },
      },
    });
    if (!partner) throw new BadRequestException('Partner profile not found');
    // Same rule as getting offers: verified, or still in the grace period of a partner from before KYC.
    if (!kycAllowsOrders(partner))
      throw new ForbiddenException(
        'Complete your verification (KYC) and wait for approval before creating orders',
      );
    return {
      createdByRole: OrderCreator.PARTNER,
      createdById: user.id,
      ownPartnerId: partner.id,
    };
  }

  /**
   * A specialist creates an order for the partner they work under: it is that partner's own order (theirs at once,
   * charged by the partner-order rule, only while the partner may take orders) with this specialist on it. Recorded
   * as made by the partner's side (there is no SPECIALIST creator), with the specialist's account as its creator.
   */
  private async specialistOrigin(userId: string): Promise<OrderOrigin> {
    const specialist = await this.prisma.specialistProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        partnerAgency: {
          select: {
            id: true,
            kycGraceUntil: true,
            isAutoVerified: true,
            kyc: { select: { status: true } },
          },
        },
      },
    });
    const partner = specialist?.partnerAgency;
    if (!specialist || !partner)
      throw new ForbiddenException(
        "You are not in a partner's team, so you cannot create orders",
      );
    if (!kycAllowsOrders(partner))
      throw new ForbiddenException(
        'Your partner must complete verification (KYC) before orders can be created',
      );
    return {
      createdByRole: OrderCreator.PARTNER,
      createdById: userId,
      ownPartnerId: partner.id,
      specialistId: specialist.id,
    };
  }

  /**
   * An admin books a service that is not in the catalog: they type the main service, the sub-service, the
   * details and the price. The order hangs off the hidden custom service, keeps the typed names on its booking
   * detail (every order screen shows those), and is offered to every available partner in the area.
   */
  async placeCustomOrderForClient(
    dto: AdminCustomOrderDto,
    origin: OrderOrigin,
  ) {
    const mainServiceName = dto.mainServiceName.trim();
    const subServiceName = dto.subServiceName.trim();
    if (!mainServiceName || !subServiceName)
      throw new BadRequestException(
        'Write the main service and the sub-service',
      );
    // Partners read all of these, so none may carry a phone number.
    [mainServiceName, subServiceName, dto.description].forEach((text) =>
      assertNoPhoneNumber(text),
    );
    // A digital custom order is delivered online: no district, no upazila, no address (owner, 2026-12-12).
    const category = dto.categoryId
      ? await this.categoryOrFail(dto.categoryId)
      : null;
    const isDigital = category?.kind === ServiceKind.DIGITAL;
    const place = this.resolvePlace(dto, isDigital);
    // Staff's Unassigned order (owner, 2026-12-08): nobody is asked. HOLD waits for a follow-up with the client, then
    // staff send it to a partner (choosing the visit's day there); CANCELLED is kept as a cancelled order.
    const unassigned = dto.unassignedStatus;
    if (unassigned && origin.ownPartnerId)
      throw new BadRequestException(
        'Only staff can keep an order without a partner',
      );
    const reason = dto.unassignedReason?.trim();
    if (unassigned === 'CANCELLED' && (!reason || reason.length < 3))
      throw new BadRequestException('Write why the order is cancelled');
    // The booking row needs a day and slot. An Unassigned order has no visit yet, so it holds a stand-in (the follow-up,
    // or today for a cancelled one) until staff choose the real one when sending it to a partner.
    let schedule: { date: string; slot: string };
    let followUpAt: Date | undefined;
    if (unassigned === 'HOLD') {
      if (!dto.followUpDate || !dto.followUpSlot)
        throw new BadRequestException('Choose the follow-up day and time');
      assertValidSchedule(dto.followUpDate, dto.followUpSlot);
      schedule = { date: dto.followUpDate, slot: dto.followUpSlot };
      followUpAt = slotWindow(
        new Date(`${schedule.date}T00:00:00.000Z`),
        schedule.slot,
      )?.start;
    } else if (unassigned === 'CANCELLED') {
      schedule = { date: dhakaToday(), slot: TIME_SLOTS[0] };
    } else {
      // Digital: the date is the delivery deadline and there is no visit window.
      assertValidSchedule(dto.scheduledDate, dto.timeSlot ?? '', new Date(), {
        requireSlot: !isDigital,
      });
      schedule = {
        date: dto.scheduledDate,
        slot: isDigital ? '' : dto.timeSlot,
      };
    }

    // A catalog main service (the Services tab's Custom card): the order is that service's custom request, like a
    // client's own (its chat tab, its partners). Without one: the hidden custom service, offered to everyone.
    const categoryServiceId = category
      ? await ensureCategoryCustomService(this.prisma, category.id)
      : null;

    const clientId = await this.resolveClientForAdmin(
      dto.clientPhone,
      dto.clientName,
    );
    const serviceId =
      categoryServiceId ?? (await ensureCustomService(this.prisma));
    const location = this.serviceLocationOf(place, isDigital);
    // No price given: like a client's custom order, it waits for the price the partner sends after the visit.
    const isPricePending = dto.price === undefined;
    const price = dto.price ?? 0;
    const order = await this.createOrder(
      () =>
        this.orders.create(
          { serviceId, originalPrice: price },
          { id: clientId, role: UserRole.CLIENT },
          location,
          {
            origin,
            ...(categoryServiceId ? { serviceIds: [categoryServiceId] } : {}),
            ...(isPricePending ? { isPricePending: true } : {}),
            ...(unassigned
              ? {
                  unassigned: {
                    status: unassigned,
                    reason: reason || 'A partner will be arranged later',
                    followUpAt,
                  },
                }
              : {}),
          },
        ),
      () => ({
        ...this.draftPlace(
          {
            ...dto,
            ...place,
            scheduledDate: schedule.date,
            timeSlot: schedule.slot,
          },
          clientId,
          origin,
        ),
        serviceName: `${mainServiceName} · ${subServiceName}`,
        description: dto.description,
        totalAmount: dto.price ?? null,
      }),
    );

    const priceLine = {
      label: subServiceName,
      unitPrice: price,
      count: 1,
      amount: price,
    };
    const priceLines = isPricePending ? [] : [priceLine];
    try {
      await this.prisma.$transaction([
        this.prisma.orderItem.create({
          data: {
            orderId: order.id,
            subServiceId: serviceId,
            nameSnapshot: subServiceName.slice(0, 100),
            unitPriceSnapshot: price,
            priceUnitSnapshot: PriceUnit.FIXED,
            quantity: 1,
            lineTotal: price,
            durationSnapshot: dto.durationMin ?? null,
          },
        }),
        this.prisma.orderBookingDetail.create({
          data: {
            orderId: order.id,
            subServiceId: serviceId,
            subServiceName,
            customServiceName: mainServiceName,
            quantity: 1,
            description: dto.description?.trim() || null,
            districtId: place.districtId,
            upazilaId: place.upazilaId,
            addressDetail: place.addressDetail,
            scheduledDate: new Date(`${schedule.date}T00:00:00.000Z`),
            timeSlot: schedule.slot,
            imageUrls: [],
            priceBreakdown: priceLines,
          },
        }),
      ]);
    } catch (error) {
      // Never leave a priced order behind without the details the partner needs.
      await this.prisma.order.delete({ where: { id: order.id } });
      throw error;
    }

    // Created as cancelled: its status history says who cancelled it and why, like any cancel.
    if (unassigned === 'CANCELLED' && origin.createdById) {
      const actor = await this.prisma.user.findUnique({
        where: { id: origin.createdById },
        select: { role: true, name: true },
      });
      if (actor) {
        await this.prisma.orderStatusLog.create({
          data: {
            orderId: order.id,
            changedById: origin.createdById,
            changedByRole: actor.role,
            changedByName: actor.name ?? null,
            fromStatus: OrderStatus.PENDING,
            toStatus: OrderStatus.CANCELLED,
            wasOnHold: false,
            isOnHold: false,
            reason: reason!,
          },
        });
      }
    }

    // An online job has no address to remember on the client's profile.
    if (!isDigital) await this.rememberAddress(clientId, place);
    return { order, quote: { lines: priceLines, total: price } };
  }

  /**
   * The client an admin books for. The number is their identity: an existing client is reused (found
   * however the number was stored: +880..., 880..., 01...), a new number becomes a client account.
   */
  private async resolveClientForAdmin(
    clientPhone: string,
    clientName?: string,
  ) {
    const client = await this.findUserByPhone(clientPhone);
    if (client && client.role !== UserRole.CLIENT) {
      throw new BadRequestException(
        `This number belongs to a ${client.role.toLowerCase()}, not a client`,
      );
    }
    if (client && client.status !== 'ACTIVE') {
      throw new BadRequestException(
        'This client is blocked or banned and cannot be ordered for',
      );
    }
    if (client) return client.id;
    const created = await this.prisma.user.create({
      data: {
        mobileNumber: clientPhone,
        name: clientName?.trim() || null,
        role: UserRole.CLIENT,
        status: 'ACTIVE',
      },
      select: { id: true },
    });
    return created.id;
  }

  /**
   * Admin's New order form: who this number is, so the form fills in the client's name and the place they
   * use (their saved address, else their latest order's). `found: false` for a new number.
   */
  async lookupClient(phone: string) {
    const user = await this.findUserByPhone(phone);
    if (!user) return { found: false as const };

    const base = {
      found: true as const,
      name: user.name,
      role: user.role,
      status: user.status,
    };
    if (user.role !== UserRole.CLIENT)
      return {
        ...base,
        districtId: null,
        upazilaId: null,
        addressDetail: null,
      };

    const [saved, lastOrder] = await Promise.all([
      this.prisma.userAddress.findFirst({
        where: { userId: user.id, isDefault: true },
        select: { addressText: true },
      }),
      this.prisma.orderBookingDetail.findFirst({
        where: { order: { client: { userId: user.id } } },
        orderBy: { createdAt: 'desc' },
        select: { districtId: true, upazilaId: true, addressDetail: true },
      }),
    ]);
    // A district without its upazila is half a place, so the profile's pair is used only when both are there.
    const hasProfileArea = Boolean(user.districtId && user.upazilaId);

    return {
      ...base,
      districtId: hasProfileArea
        ? user.districtId
        : (lastOrder?.districtId ?? null),
      upazilaId: hasProfileArea
        ? user.upazilaId
        : (lastOrder?.upazilaId ?? null),
      addressDetail: saved?.addressText ?? lastOrder?.addressDetail ?? null,
    };
  }

  private findUserByPhone(phone: string) {
    return this.prisma.user.findFirst({
      where: { mobileNumber: { in: phoneLookupVariants(phone) } },
      // If old data holds the number twice, the first (original) account wins.
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        role: true,
        status: true,
        districtId: true,
        upazilaId: true,
      },
    });
  }

  /**
   * The + button's Quotation (a partner or an admin): a custom order with no fixed price, made together with its
   * first price (the quotation), item by item. A partner's is theirs and running at once; an admin's is offered to
   * partners like any admin order. The client talks it over in the order chat; the partner or an admin can edit
   * the price (OrderQuoteService.send); accepting makes it the order's price, as for any custom order.
   */
  async placeQuotationOrder(dto: QuotationOrderDto, origin: OrderOrigin) {
    const mainServiceName = dto.mainServiceName.trim();
    const subServiceName = dto.subServiceName.trim();
    if (!mainServiceName || !subServiceName)
      throw new BadRequestException(
        'Write the main service and the sub-service',
      );
    // Partners and the client read all of these, so none may carry a phone number.
    [mainServiceName, subServiceName, dto.description].forEach((text) =>
      assertNoPhoneNumber(text),
    );
    assertQuoteHasNoPhoneNumber(dto);

    /*
     * A digital quotation (owner, 2026-12-12) is the work written out, one total and a deadline in days: no place
     * and no visit window are asked for, so the order is stored as an online job. A Home & Field quotation is
     * exactly as it always was: it is still refused without a valid district, upazila, address and time slot.
     * Which of the two it is comes from the chosen main service, as everywhere else.
     */
    const category = dto.categoryId
      ? await this.categoryOrFail(dto.categoryId)
      : null;
    const isDigital = category?.kind === ServiceKind.DIGITAL;
    const place = this.resolvePlace(dto, isDigital);
    assertValidSchedule(dto.scheduledDate, dto.timeSlot ?? '', undefined, {
      requireSlot: !isDigital,
    });
    // Checked before anything is saved: a quotation without a counted line has no price to accept.
    const { items, totalAmount } = buildQuoteItems(dto.items);

    const clientId = await this.resolveClientForAdmin(
      dto.clientPhone,
      dto.clientName,
    );
    // The chosen main service's own custom service, so a digital quotation is a digital order (its chat tab, its
    // partners); without one, the hidden custom service as before.
    const serviceId = category
      ? await ensureCategoryCustomService(this.prisma, category.id)
      : await ensureCustomService(this.prisma);
    // A digital order is not matched by area at all (docs/digital-service.md).
    const location = this.serviceLocationOf(place, isDigital);
    const order = await this.createOrder(
      () =>
        this.orders.create(
          { serviceId, originalPrice: 0 },
          { id: clientId, role: UserRole.CLIENT },
          location,
          { origin, isPricePending: true },
        ),
      () => ({
        ...this.draftPlace({ ...dto, ...place }, clientId, origin),
        serviceName: `Quotation: ${mainServiceName} · ${subServiceName}`,
        description: dto.description,
        lines: items,
        totalAmount,
      }),
    );

    try {
      await this.prisma.$transaction([
        this.prisma.orderItem.create({
          data: {
            orderId: order.id,
            subServiceId: serviceId,
            nameSnapshot: subServiceName.slice(0, 100),
            unitPriceSnapshot: 0,
            priceUnitSnapshot: PriceUnit.FIXED,
            quantity: 1,
            lineTotal: 0,
            durationSnapshot: dto.durationMin ?? null,
          },
        }),
        this.prisma.orderBookingDetail.create({
          data: {
            orderId: order.id,
            subServiceId: serviceId,
            subServiceName,
            customServiceName: mainServiceName,
            quantity: 1,
            description: dto.description?.trim() || null,
            districtId: place.districtId,
            upazilaId: place.upazilaId,
            addressDetail: place.addressDetail,
            scheduledDate: new Date(`${dto.scheduledDate}T00:00:00.000Z`),
            // A digital order has no visit window: the date is the delivery deadline.
            timeSlot: dto.timeSlot ?? '',
            imageUrls: [],
            priceBreakdown: [],
          },
        }),
        this.prisma.orderQuote.create({
          data: {
            orderId: order.id,
            requestedById: origin.createdById,
            items: items as unknown as Prisma.InputJsonValue,
            totalAmount,
            note: dto.note?.trim() || null,
          },
        }),
      ]);
    } catch (error) {
      // Never leave a quotation order behind without its details or its price.
      await this.prisma.order.delete({ where: { id: order.id } });
      throw error;
    }

    // An online job has no address to remember on the client's profile.
    if (!isDigital) await this.rememberAddress(clientId, place);
    return { order, quote: { lines: [], total: totalAmount } };
  }

  async placeOrder(
    dto: PlaceOrderDto,
    user: { id: string; role: UserRole },
    origin?: OrderOrigin,
  ) {
    // The partner reads this text, so it cannot carry the client's phone number.
    assertNoPhoneNumber(dto.description);
    const { subService, quote } = await this.priceSelection(dto);

    const isDigital = subService.category.kind === ServiceKind.DIGITAL;
    const place = this.resolvePlace(dto, isDigital);
    assertValidSchedule(dto.scheduledDate, dto.timeSlot ?? '', new Date(), {
      requireSlot: !isDigital,
    });
    const imageUrls = dto.imageUrls ?? [];
    if (imageUrls.some((url) => !UPLOAD_URL_PATTERN.test(url))) {
      throw new BadRequestException('Unsupported image attachment');
    }

    // Reuses the order rules: partner matching and one active order per service.
    const order = await this.createOrder(
      () =>
        this.orders.create(
          { serviceId: subService.id, originalPrice: quote.total },
          user,
          this.serviceLocationOf(place, isDigital),
          { origin },
        ),
      () => ({
        ...this.draftPlace({ ...dto, ...place }, user.id, origin),
        categoryId: subService.categoryId,
        serviceId: subService.id,
        serviceName: subService.name,
        description: dto.description,
        lines: quote.lines,
        totalAmount: quote.total,
      }),
    );

    const quantity = quote.lines[0].count;
    try {
      await this.prisma.$transaction([
        this.prisma.orderItem.create({
          data: {
            orderId: order.id,
            subServiceId: subService.id,
            nameSnapshot: subService.name.slice(0, 100),
            unitPriceSnapshot: subService.basePrice,
            priceUnitSnapshot: subService.priceUnit,
            quantity,
            lineTotal: quote.lines[0].amount,
            durationSnapshot: subService.durationMin,
          },
        }),
        this.prisma.orderBookingDetail.create({
          data: {
            orderId: order.id,
            subServiceId: subService.id,
            subServiceName: subService.name,
            quantity,
            description: dto.description?.trim() || null,
            districtId: place.districtId,
            upazilaId: place.upazilaId,
            addressDetail: place.addressDetail,
            scheduledDate: new Date(`${dto.scheduledDate}T00:00:00.000Z`),
            // A digital order has no visit window: its date is the delivery deadline.
            timeSlot: dto.timeSlot ?? '',
            imageUrls,
            // Surcharge lines (e.g. risky outdoor unit) have no sub-service, so they live here.
            priceBreakdown: quote.lines as unknown as Prisma.InputJsonValue,
          },
        }),
      ]);
    } catch (error) {
      // Never leave a priced order behind without the details the partner needs.
      await this.prisma.order.delete({ where: { id: order.id } });
      throw error;
    }

    // An online job has no address to remember on the client's profile.
    if (!isDigital) await this.rememberAddress(user.id, place);
    return { order, quote };
  }

  /**
   * Keeps the place of the latest order on the client's profile (district, upazila and the default saved
   * address), so the next Place Order form starts filled in. The order is already placed, so a failure
   * here is only logged: the client just types the address again next time.
   */
  private async rememberAddress(userId: string, place: OrderPlace) {
    const addressText = place.addressDetail.trim();
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: { districtId: place.districtId, upazilaId: place.upazilaId },
        });
        const saved = await tx.userAddress.findFirst({
          where: { userId, isDefault: true },
          select: { id: true },
        });
        if (saved)
          await tx.userAddress.update({
            where: { id: saved.id },
            data: { addressText },
          });
        else
          await tx.userAddress.create({
            data: { userId, addressText, isDefault: true },
          });
      });
    } catch (error) {
      this.logger.warn(
        `Order address not saved to the profile: ${(error as Error).message}`,
      );
    }
  }

  /** Live total of a cart; same maths as the real order, nothing is saved. */
  async quoteCart(dto: QuoteCartDto) {
    const { quote } = await this.priceCart(dto);
    return quote;
  }

  /**
   * A cart of one main service's options becomes one order (one chat tab). Its first sub-service is the order's
   * service for older screens; every option is an order item, and only partners offering all of them are asked.
   */
  /** An admin orders a cart for a client by phone number; then it is exactly the client's own cart order. */
  async placeCartOrderForClient(
    dto: AdminPlaceCartOrderDto,
    origin: OrderOrigin,
  ) {
    const { clientPhone, clientName, ...cart } = dto;
    const clientId = await this.resolveClientForAdmin(clientPhone, clientName);
    return this.placeCartOrder(
      cart,
      { id: clientId, role: UserRole.CLIENT },
      origin,
    );
  }

  async placeCartOrder(
    dto: PlaceCartOrderDto,
    user: { id: string; role: UserRole },
    origin?: OrderOrigin,
  ) {
    assertNoPhoneNumber(dto.description);
    const { picked, quote, kind } = await this.priceCart(dto);
    const place = this.assertPlace(dto, kind);
    const isDigital = kind === ServiceKind.DIGITAL;

    const serviceIds = [
      ...new Set(picked.map((item) => item.variant.serviceId)),
    ];
    // The partner the client picked for themselves, if they picked one: asked before anything is written.
    const givenToPartnerId = dto.partnerUserId
      ? await this.chosenPartnerId(
          dto.partnerUserId,
          { id: dto.categoryId, kind },
          user.id,
          serviceIds,
        )
      : undefined;
    const firstName = picked[0].variant.service.name;
    const title =
      picked.length === 1 ? firstName : `${firstName} +${picked.length - 1}`;
    const order = await this.createOrder(
      () =>
        this.orders.create(
          { serviceId: serviceIds[0], originalPrice: quote.total },
          user,
          this.serviceLocationOf(place, isDigital),
          {
            serviceIds,
            origin,
            revisionAllowance: revisionsOf(picked),
            givenToPartnerId,
          },
        ),
      () => ({
        ...this.draftPlace({ ...dto, ...place }, user.id, origin),
        categoryId: dto.categoryId,
        serviceId: serviceIds[0],
        serviceName: title,
        description: dto.description,
        lines: quote.lines,
        totalAmount: quote.total,
      }),
    );
    try {
      await this.prisma.$transaction([
        ...picked.map((item, index) =>
          this.prisma.orderItem.create({
            data: {
              orderId: order.id,
              subServiceId: item.variant.serviceId,
              variantId: item.variant.id,
              variantNameSnapshot: item.variant.name.slice(0, 100),
              nameSnapshot: item.variant.service.name.slice(0, 100),
              unitPriceSnapshot: item.variant.price,
              priceUnitSnapshot: item.variant.priceUnit,
              quantity: quote.lines[index].count,
              lineTotal: quote.lines[index].amount,
              durationSnapshot: item.variant.durationMin,
            },
          }),
        ),
        this.bookingDetail(
          order.id,
          dto,
          {
            subServiceId: serviceIds[0],
            subServiceName: title,
            quantity: quote.lines[0].count,
            description: dto.description,
            lines: quote.lines,
          },
          place,
        ),
      ]);
    } catch (error) {
      // Never leave a priced order behind without the details the partner needs.
      await this.prisma.order.delete({ where: { id: order.id } });
      throw error;
    }

    // An online job has no address to remember on the client's profile.
    if (!isDigital) await this.rememberAddress(user.id, place);
    return { order, quote };
  }

  /**
   * The client's Custom card: a problem the catalog does not list. The order has no price (the visit is free);
   * it lands in the main service's chat as a tab and the partner sends a quote after the visit (OrderQuoteService).
   */
  async placeClientCustomOrder(
    dto: ClientCustomOrderDto,
    user: { id: string; role: UserRole },
  ) {
    assertNoPhoneNumber(dto.description);
    const category = await this.prisma.serviceCategory.findFirst({
      where: {
        id: dto.categoryId,
        level: CatalogLevel.MAIN_SERVICE,
        isActive: true,
        isDeleted: false,
      },
      select: { id: true, name: true, kind: true },
    });
    if (!category) throw new NotFoundException('Service not found');
    const place = this.assertPlace(dto, category.kind);
    const isDigital = category.kind === ServiceKind.DIGITAL;

    // The partner the client picked for themselves, if they picked one. Asked before anything at all is
    // written, so a refusal leaves no half-made order and no hidden service row behind it.
    const givenToPartnerId = dto.partnerUserId
      ? await this.chosenPartnerId(dto.partnerUserId, category, user.id)
      : undefined;

    const serviceId = await ensureCategoryCustomService(
      this.prisma,
      category.id,
    );
    const order = await this.createOrder(
      () =>
        this.orders.create(
          { serviceId, originalPrice: 0 },
          user,
          this.serviceLocationOf(place, isDigital),
          { serviceIds: [serviceId], isPricePending: true, givenToPartnerId },
        ),
      () => ({
        ...this.draftPlace({ ...dto, ...place }, user.id),
        categoryId: category.id,
        serviceName: `Custom: ${category.name}`,
        description: dto.description,
      }),
    );

    const name = `Custom: ${category.name}`.slice(0, 100);
    try {
      await this.prisma.$transaction([
        this.prisma.orderItem.create({
          data: {
            orderId: order.id,
            subServiceId: serviceId,
            nameSnapshot: name,
            unitPriceSnapshot: 0,
            priceUnitSnapshot: PriceUnit.FIXED,
            quantity: 1,
            lineTotal: 0,
          },
        }),
        this.bookingDetail(
          order.id,
          dto,
          {
            subServiceId: serviceId,
            subServiceName: name,
            quantity: 1,
            description: dto.description,
            lines: [],
          },
          place,
        ),
      ]);
    } catch (error) {
      await this.prisma.order.delete({ where: { id: order.id } });
      throw error;
    }

    // An online job has no address to remember on the client's profile.
    if (!isDigital) await this.rememberAddress(user.id, place);
    return { order, quote: { lines: [], total: 0 } };
  }

  /**
   * The partner a client picked for themselves, turned into the partner **profile** id the order is written
   * with -- and refused if they may not take the work (owner, 2027-01-01).
   *
   * Picking a partner must never get around a rule that dispatch would have applied, so the answer comes from
   * `partnerBlockedReason`, the one list both the waves and an admin's "Send to a partner" read: banned,
   * restricted, at their due limit, switched off. Two things are asked on top of it, because they are what
   * the client's pick means: the partner's own side must be open (`partnerStatus`), and they must work in
   * **this main service** -- the order's own service is the category's hidden Custom one, which nobody has
   * switched on, so the skill is read against the category instead.
   */
  private async chosenPartnerId(
    partnerUserId: string,
    category: { id: string; kind: ServiceKind },
    clientUserId: string,
    /** A cart: they must offer every sub-service in it, the same bar dispatch sets. */
    serviceIds?: string[],
  ): Promise<string> {
    const wanted = serviceIds ? [...new Set(serviceIds)] : null;
    const partner = await this.prisma.partnerProfile.findUnique({
      where: { userId: partnerUserId },
      select: {
        id: true,
        kind: true,
        partnerStatus: true,
        isAvailable: true,
        isBlockedForNegative: true,
        walletBalance: true,
        isCompanyEmployee: true,
        dueLimit: true,
        user: {
          select: {
            id: true,
            status: true,
            isRestricted: true,
            serviceAssignments: {
              where: {
                isActive: true,
                service: wanted
                  ? { id: { in: wanted }, isActive: true, isDeleted: false }
                  : {
                      categoryId: category.id,
                      isActive: true,
                      isDeleted: false,
                    },
              },
              select: { id: true },
            },
          },
        },
      },
    });
    if (!partner) throw new NotFoundException('Partner not found');
    if (partner.partnerStatus !== UserStatus.ACTIVE)
      throw new BadRequestException(
        'This partner is not taking orders right now',
      );
    if (partner.kind !== category.kind)
      throw new BadRequestException(
        'This partner does not do this kind of work',
      );

    const reason = partnerBlockedReason(
      partner,
      clientUserId,
      false,
      await readPartnerDueLimit(this.prisma),
    );
    if (reason)
      throw new BadRequestException(
        `This partner cannot take the order: ${reason}`,
      );
    // One of the cart's sub-services is not theirs: they cannot do the whole job, so they get none of it.
    if (wanted && partner.user.serviceAssignments.length < wanted.length)
      throw new BadRequestException(
        'This partner does not offer everything in this order',
      );
    return partner.id;
  }

  /**
   * The chosen main service, with the kind that decides the order's rules (docs/digital-service.md). Read once,
   * before anything is saved, so one lookup answers both "does it exist" and "is it digital".
   */
  private async categoryOrFail(categoryId: string) {
    const category = await this.prisma.serviceCategory.findFirst({
      where: {
        id: categoryId,
        level: CatalogLevel.MAIN_SERVICE,
        isActive: true,
        isDeleted: false,
      },
      select: { id: true, kind: true },
    });
    if (!category) throw new NotFoundException('Service not found');
    return category;
  }

  /**
   * A digital **package** is born paid (owner, 2026-12-29). A client picking one is refused here, so the only
   * way in is `POST payment-gateway/digital/start`, which sends them to the gateway and places the order from
   * `DigitalCheckoutService` once the money is confirmed.
   *
   * A digital **custom** request is not checked: it is placed with no payment, and the money is asked for after
   * a price is agreed in the chat. Staff and partner endpoints are deliberately untouched too: they book for
   * somebody else and cannot pay for them. This is a controller-level check on purpose --
   * `DigitalCheckoutService` calls the place* methods below directly, after the payment, and must get through.
   */
  async assertNotDigital(ids: {
    categoryId?: string | null;
    serviceId?: string | null;
  }) {
    const kind = ids.categoryId
      ? (await this.categoryOrFail(ids.categoryId)).kind
      : ids.serviceId
        ? (
            await this.prisma.service.findFirst({
              where: { id: ids.serviceId, isActive: true, isDeleted: false },
              select: { category: { select: { kind: true } } },
            })
          )?.category.kind
        : null;
    if (kind === ServiceKind.DIGITAL)
      throw new BadRequestException(
        'A digital package is confirmed only after its payment',
      );
  }

  private draftPlace(
    // Every caller spreads the resolved place over the dto, so an online job carries ONLINE_PLACE here.
    dto: OrderPlace & Pick<OrderPlaceFieldsDto, 'scheduledDate' | 'timeSlot'>,
    clientUserId: string,
    origin?: OrderOrigin,
  ): Omit<UnservedOrderDraft, 'serviceName'> {
    return {
      clientUserId,
      createdByRole: origin?.createdByRole ?? OrderCreator.CLIENT,
      createdById: origin?.createdById ?? clientUserId,
      districtId: dto.districtId,
      upazilaId: dto.upazilaId,
      addressDetail: dto.addressDetail,
      scheduledDate: dto.scheduledDate,
      // A digital order has no visit window (docs/digital-service.md); its date is the delivery deadline.
      timeSlot: dto.timeSlot ?? '',
    };
  }

  /**
   * Where the order is done. A Home & Field order must name a real district, upazila and address, exactly as it
   * always had to; a digital order has none at all (owner, 2026-12-12) and is stored as an online job.
   */
  private resolvePlace(
    dto: { districtId?: number; upazilaId?: number; addressDetail?: string },
    isDigital: boolean,
  ): OrderPlace {
    if (isDigital) return { ...ONLINE_PLACE };
    if (
      !dto.districtId ||
      !dto.upazilaId ||
      !this.locations.isValidLocation(dto.districtId, dto.upazilaId)
    ) {
      throw new BadRequestException(
        'Please choose a valid district and upazila',
      );
    }
    const addressDetail = dto.addressDetail?.trim();
    if (!addressDetail) throw new BadRequestException('Write the address');
    return {
      districtId: dto.districtId,
      upazilaId: dto.upazilaId,
      addressDetail,
    };
  }

  /** The area the order is matched in: a digital order is matched by rank only, never by area. */
  private serviceLocationOf(place: OrderPlace, isDigital: boolean) {
    return isDigital
      ? undefined
      : { districtId: place.districtId, upazilaId: place.upazilaId };
  }

  private assertPlace(
    dto: OrderPlaceFieldsDto,
    kind: ServiceKind = ServiceKind.HOME,
  ) {
    const place = this.resolvePlace(dto, kind === ServiceKind.DIGITAL);
    // Home & Field: a day and a visit window, as always. Digital: the day alone, the delivery deadline.
    assertValidSchedule(dto.scheduledDate, dto.timeSlot ?? '', new Date(), {
      requireSlot: kind !== ServiceKind.DIGITAL,
    });
    if ((dto.imageUrls ?? []).some((url) => !UPLOAD_URL_PATTERN.test(url))) {
      throw new BadRequestException('Unsupported image attachment');
    }
    return place;
  }

  private bookingDetail(
    orderId: string,
    dto: OrderPlaceFieldsDto,
    detail: {
      subServiceId: string;
      subServiceName: string;
      quantity: number;
      description?: string;
      lines: PriceLine[];
    },
    place: OrderPlace,
  ) {
    return this.prisma.orderBookingDetail.create({
      data: {
        orderId,
        subServiceId: detail.subServiceId,
        subServiceName: detail.subServiceName.slice(0, 200),
        quantity: detail.quantity,
        description: detail.description?.trim() || null,
        districtId: place.districtId,
        upazilaId: place.upazilaId,
        addressDetail: place.addressDetail,
        scheduledDate: new Date(`${dto.scheduledDate}T00:00:00.000Z`),
        timeSlot: dto.timeSlot ?? '',
        imageUrls: dto.imageUrls ?? [],
        priceBreakdown: detail.lines as unknown as Prisma.InputJsonValue,
      },
    });
  }

  /** Resolves the cart's options (all live, all of the given main service) and prices them. */
  private async priceCart(dto: QuoteCartDto) {
    if (dto.items.length === 0)
      throw new BadRequestException('Add at least one service to the cart');
    const variants = await this.prisma.serviceVariant.findMany({
      where: {
        id: { in: dto.items.map((item) => item.variantId) },
        isActive: true,
        isDeleted: false,
        service: {
          isActive: true,
          isDeleted: false,
          isCustom: false,
          categoryId: dto.categoryId,
        },
      },
      select: {
        id: true,
        name: true,
        price: true,
        priceUnit: true,
        durationMin: true,
        // Digital options carry their own free revisions (Basic / Standard 3, Premium 6); null = the default.
        freeRevisions: true,
        serviceId: true,
        service: { select: { name: true } },
      },
    });
    const picked = dto.items.map((item) => {
      const variant = variants.find((row) => row.id === item.variantId);
      if (!variant)
        throw new BadRequestException(
          'A service in your cart is no longer available',
        );
      return { variant, quantity: item.quantity ?? 1 };
    });

    const category = await this.prisma.serviceCategory.findFirst({
      where: {
        id: dto.categoryId,
        level: CatalogLevel.MAIN_SERVICE,
        isActive: true,
        isDeleted: false,
      },
      select: {
        // Which of the two kinds of service this cart is (docs/digital-service.md): HOME books a visit window,
        // DIGITAL a delivery deadline.
        kind: true,
        questions: {
          where: { isActive: true },
          select: {
            id: true,
            text: true,
            options: {
              select: {
                id: true,
                label: true,
                unitPrice: true,
                isCountable: true,
              },
            },
          },
        },
      },
    });
    if (!category) throw new NotFoundException('Service not found');

    const quote = calculateCartQuote(
      picked.map(({ variant, quantity }) => ({
        name:
          variant.name === 'Standard'
            ? variant.service.name
            : `${variant.service.name} (${variant.name})`,
        unitPrice: Number(variant.price),
        isCountable: variant.priceUnit !== PriceUnit.FIXED,
        maxCount: MAX_QUANTITY[variant.priceUnit],
        quantity,
      })),
      this.resolveAnswers(dto, category.questions),
    );
    return { picked, quote, kind: category.kind };
  }

  private async priceSelection(dto: QuoteOrderDto) {
    const subService = await this.prisma.service.findFirst({
      where: { id: dto.serviceId, isActive: true, isDeleted: false },
      include: {
        category: {
          select: {
            isActive: true,
            // Digital work is delivered online: a deadline, no visit window and no place.
            kind: true,
            questions: {
              where: { isActive: true },
              select: {
                id: true,
                text: true,
                options: {
                  select: {
                    id: true,
                    label: true,
                    unitPrice: true,
                    isCountable: true,
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!subService || !subService.category.isActive)
      throw new NotFoundException('Service not found');

    const quote = calculateQuote(
      {
        name: subService.name,
        unitPrice: Number(subService.basePrice),
        isCountable: subService.priceUnit !== PriceUnit.FIXED,
        maxCount: MAX_QUANTITY[subService.priceUnit],
      },
      dto.quantity ?? 1,
      this.resolveAnswers(dto, subService.category.questions),
    );
    return { subService, quote };
  }

  private resolveAnswers(
    dto: Pick<QuoteOrderDto, 'answers'>,
    questions: Array<{
      id: string;
      text: string;
      options: Array<{
        id: string;
        label: string;
        unitPrice: Prisma.Decimal;
        isCountable: boolean;
      }>;
    }>,
  ): PricedAnswer[] {
    return (dto.answers ?? []).map((answer) => {
      const question = questions.find((item) => item.id === answer.questionId);
      const option = question?.options.find(
        (item) => item.id === answer.optionId,
      );
      if (!question || !option)
        throw new BadRequestException('Invalid answer for this service');
      return {
        questionText: question.text,
        option: { ...option, unitPrice: Number(option.unitPrice) },
        count: answer.count ?? 1,
      };
    });
  }
}
