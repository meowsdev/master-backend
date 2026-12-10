import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { OrderStatus, UserRole } from '@prisma/client';
import { map } from 'rxjs';
import { isOrderChatOpen } from '../chat/order-chat-policy';
import { revisionDeadline } from '../service-revision/revision-window';
import { orderTiming, TimingSource } from '../order-timing/timing-rules';
import { isOrderStaff } from '../auth/role-policy';
import { reviewWindowEndsAt } from '../provider-review/review-publishing';

/** Stamp the moment an order is completed; it starts the revision window. Empty for other statuses. */
export function completionStamp(status?: OrderStatus | string) {
  return status === OrderStatus.COMPLETED ? { completedAt: new Date() } : {};
}

/** Stamp the moment a PENDING order is first taken (accepted or started). Empty for every other change. */
export function acceptanceStamp(currentStatus: OrderStatus | string, newStatus?: OrderStatus | string) {
  const isTaken = newStatus === OrderStatus.ACCEPTED || newStatus === OrderStatus.IN_PROGRESS;
  return currentStatus === OrderStatus.PENDING && isTaken ? { acceptedAt: new Date() } : {};
}

/**
 * A completed order the customer has not reviewed yet keeps its tab (so the payment result and
 * the review card stay visible) for as long as the warranty window lasts. Chat itself stays closed.
 */
export function isReviewPending(order: { orderStatus?: OrderStatus; providerReview?: unknown; completedAt?: Date | null }): boolean {
  if (order.orderStatus !== OrderStatus.COMPLETED || order.providerReview) return false;
  const deadline = revisionDeadline(order);
  return deadline !== null && Date.now() < deadline.getTime();
}

interface NamedUser {
  id?: string;
  name?: string | null;
  username?: string | null;
  profilePhoto?: string | null;
  addresses?: Array<{ addressText: string }>;
}

interface AssigneeSource {
  technician?: { user?: NamedUser | null } | null;
  provider?: { companyName?: string | null; user?: NamedUser | null } | null;
}

export interface AssigneeLabels {
  /** "@hamid115", or null when no technician is assigned. */
  technician: string | null;
  /** Company name (it has priority) or else "@username"; null when no provider is known. */
  provider: string | null;
  /** The one name to show first: the technician, or with none the provider. */
  primary: string | null;
  /** "@manik05": the provider's username. */
  providerUsername: string | null;
  /** The provider's company name; their own name when they have no company. */
  providerName: string | null;
}

const NO_ASSIGNEE: AssigneeLabels = { technician: null, provider: null, primary: null, providerUsername: null, providerName: null };

/** An order counts as accepted once a provider took it; before that nobody's name is shown. */
export function isOrderAccepted(order: { orderStatus?: OrderStatus; acceptedAt?: Date | null }): boolean {
  if (order.acceptedAt) return true;
  const status = order.orderStatus;
  return status === OrderStatus.ACCEPTED || status === OrderStatus.IN_PROGRESS || status === OrderStatus.COMPLETED || status === OrderStatus.DISPUTED;
}

export function buildAssigneeLabels(order: AssigneeSource, isAccepted = true): AssigneeLabels {
  // The customer sees only the order id until a provider accepts.
  if (!isAccepted) return NO_ASSIGNEE;

  const technicianUsername = order.technician?.user?.username;
  const technician = technicianUsername ? `@${technicianUsername}` : null;

  const company = order.provider?.companyName?.trim();
  const providerUsername = order.provider?.user?.username;
  const provider = company || (providerUsername ? `@${providerUsername}` : null);

  const providerName = company || order.provider?.user?.name?.trim() || null;

  return {
    technician,
    provider,
    primary: technician ?? provider,
    providerUsername: providerUsername ? `@${providerUsername}` : null,
    providerName,
  };
}

/** Shown on the customer's order tab once a provider has accepted: who is coming, and from where. */
export interface AssignmentCard {
  /** TECHNICIAN when one is assigned, otherwise the provider handles the job personally. */
  role: 'TECHNICIAN' | 'PROVIDER';
  name: string | null;
  photoUrl: string | null;
  workshopAddress: string | null;
  shopName: string | null;
  /** The provider and the technician each, so the card can name both and open their profiles. Optional (additive). */
  provider?: { userId: string | null; name: string | null } | null;
  technician?: { userId: string | null; name: string | null } | null;
}

const personOf = (user?: NamedUser | null) => (user ? { userId: user.id ?? null, name: user.name ?? user.username ?? null } : null);

/**
 * Only customers-safe fields: no phone numbers, wallet or KYC. Shown from the moment a provider has the order
 * (accepted, or assigned by an admin) and kept afterwards, also when it is later cancelled: it is part of the chat's
 * history. Null while the order is only offered (the provider on a pending row is a stand-in).
 */
export function buildAssignmentCard(order: AssigneeSource & { orderStatus?: OrderStatus; acceptedAt?: Date | null }): AssignmentCard | null {
  const isAccepted = order.orderStatus && order.orderStatus !== OrderStatus.PENDING && (order.orderStatus !== OrderStatus.CANCELLED || Boolean(order.acceptedAt));
  if (!isAccepted) return null;

  const technicianUser = order.technician?.user;
  const providerUser = order.provider?.user;
  const worker = technicianUser ?? providerUser;
  if (!worker) return null;

  return {
    role: technicianUser ? 'TECHNICIAN' : 'PROVIDER',
    name: worker.name ?? worker.username ?? null,
    photoUrl: worker.profilePhoto ?? providerUser?.profilePhoto ?? null,
    workshopAddress: providerUser?.addresses?.[0]?.addressText ?? null,
    shopName: order.provider?.companyName?.trim() || null,
    provider: personOf(providerUser),
    technician: personOf(technicianUser),
  };
}

type OrderLike = AssigneeSource & { orderStatus?: OrderStatus; providerReview?: unknown; completedAt?: Date | null; acceptedAt?: Date | null } & Partial<Parameters<typeof isOrderChatOpen>[0]>;

type Viewer = { id?: string; role?: string } | undefined;
type ReviewSource = {
  orderStatus?: OrderStatus;
  completedAt?: Date | null;
  providerReview?: { publishedAt?: Date | null } | null;
  customerRating?: { publishedAt?: Date | null } | null;
};

/**
 * Blind reviews (review-publishing.ts): each side sees its own review, and the other side's only once published.
 * Staff see both (the app labels the unpublished ones). Anyone else (no role) sees only published ones.
 * `counterpartReviewed` tells a side the other one has reviewed (not what), so they know theirs unlocks it.
 */
function reviewView(order: ReviewSource, viewer: Viewer) {
  if (!('providerReview' in order) && !('customerRating' in order)) return {};
  const windowEndsAt = reviewWindowEndsAt(order)?.toISOString() ?? null;
  if (viewer?.role && isOrderStaff(viewer.role as UserRole)) return { reviewWindowEndsAt: windowEndsAt };
  const review = order.providerReview ?? null;
  const rating = order.customerRating ?? null;
  const isCustomer = viewer?.role === UserRole.CUSTOMER;
  const isWorker = viewer?.role === UserRole.PROVIDER || viewer?.role === UserRole.TECHNICIAN;
  return {
    reviewWindowEndsAt: windowEndsAt,
    providerReview: isCustomer || review?.publishedAt ? review : null,
    customerRating: isWorker || rating?.publishedAt ? rating : null,
    counterpartReviewed: isCustomer ? Boolean(rating) : isWorker ? Boolean(review) : false,
  };
}

/** Who is on an order, for the avatar row in the chat header and on the order card. */
export type OrderPersonRole = 'CUSTOMER' | 'PROVIDER' | 'TECHNICIAN' | 'COUNSELOR' | 'ADMIN';

export interface OrderPerson {
  userId: string;
  role: OrderPersonRole;
  name: string | null;
  photoUrl: string | null;
}

type OfficeUser = NamedUser & { role?: string | null };

interface PeopleSource {
  customer?: { user?: NamedUser | null } | null;
  provider?: { companyName?: string | null; user?: NamedUser | null } | null;
  technician?: { user?: NamedUser | null } | null;
  counselor?: OfficeUser | null;
  createdBy?: OfficeUser | null;
}

/**
 * The order's people, each with the id their profile is opened by (owner, 2026-12-10). The customer is in it for
 * everyone, and the provider and technician once one has really taken the order (isAccepted). Who in the office looks after the
 * order (the counselor, and an office account that made it) is office information: staff see it, so do the provider
 * and technician on the order (they need their counselor to hand a customer over), never the customer.
 */
export function buildOrderPeople(
  order: PeopleSource,
  viewer: Viewer,
  isAccepted = true,
): OrderPerson[] {
  const people: OrderPerson[] = [];
  const add = (role: OrderPersonRole, user: NamedUser | null | undefined, name?: string | null) => {
    if (!user?.id) return;
    people.push({ userId: user.id, role, name: name || user.name || user.username || null, photoUrl: user.profilePhoto ?? null });
  };

  add('CUSTOMER', order.customer?.user);
  /*
   * Until a provider takes the order, the row's provider is only a stand-in the database needs (an Unassigned or
   * offered order has nobody). Nobody from the partner side goes on the avatar row then (owner, 2026-12-10): staff
   * add the provider later, and until then the row is the office and the customer.
   */
  if (isAccepted) {
    add('PROVIDER', order.provider?.user, order.provider?.companyName?.trim() || null);
    add('TECHNICIAN', order.technician?.user);
  }

  const isStaffViewer = Boolean(viewer?.role && isOrderStaff(viewer.role as UserRole));
  const isWorkerOnOrder =
    isWorkerRole(viewer?.role) && Boolean(viewer?.id) && (order.provider?.user?.id === viewer?.id || order.technician?.user?.id === viewer?.id);
  if (!isStaffViewer && !isWorkerOnOrder) return people;

  add('COUNSELOR', order.counselor);
  const creator = order.createdBy;
  const isOfficeCreator = Boolean(creator?.role && isOrderStaff(creator.role as UserRole));
  if (creator?.id && isOfficeCreator && creator.id !== order.counselor?.id) add('ADMIN', creator);
  return people;
}

/** The creator's name only, as every role has always received it: never their id, photo or role. */
function creatorView(order: object) {
  if (!('createdBy' in order)) return {};
  const creator = (order as { createdBy?: OfficeUser | null }).createdBy;
  return { createdBy: creator ? { name: creator.name ?? null } : null };
}

const addOrderView = <T extends object>(order: T, viewer?: Viewer) => {
  const source = order as OrderLike;
  return {
    ...order,
    assignee: buildAssigneeLabels(source, isOrderAccepted(source)),
    assignmentCard: buildAssignmentCard(source),
    // Needs orderStatus + revisions; list endpoints include both.
    // False while the order is only offered to providers: the provider on the row is a stand-in until someone accepts.
    isAccepted: isOrderAccepted(source),
    isReviewPending: isReviewPending(source),
    isChatOpen: source.orderStatus && source.revisions ? isOrderChatOpen({ orderStatus: source.orderStatus, revisions: source.revisions, isOnHold: (source as { isOnHold?: boolean | null }).isOnHold, unservedAt: (source as { unservedAt?: Date | null }).unservedAt }) : undefined,
    /** Last moment the customer (or an admin) may send it back for revision: 7 days after completion. */
    revisionDeadline: revisionDeadline(source)?.toISOString() ?? null,
    /** False when the customer has not verified their number by OTP: the provider can only take cash. */
    canPayOnline: customerCanPayOnline(order as Parameters<typeof customerCanPayOnline>[0]),
    /** The unverified customer's number, for the provider / technician on this order only; null otherwise. */
    customerPhoneForWorker: customerPhoneForWorker(
      order as ContactSource,
      viewer,
      isOrderAccepted(source),
    ),
    /** Arrival / work deadlines and lateness (order-timing); null for untimed or untaken orders. */
    timing: safeTiming(order),
    /** The avatar row's people (header and order card), each already filtered for this viewer. */
    people: buildOrderPeople(order as PeopleSource, viewer, isOrderAccepted(source)),
    // The counselor relation is only loaded to build `people`; it never goes out on its own.
    counselor: undefined,
    ...creatorView(order),
    ...customServiceView(order as CustomServiceSource),
    ...reviewView(order as ReviewSource, viewer),
    // Which counselor looks after the order is office information: staff only. The follow-up time is for staff and
    // the order's provider / technician (their hold's follow-up; owner, 2026-12-08), never the customer.
    ...(viewer && !isOrderStaff(viewer.role) ? { counselorId: undefined, followUpByWorker: undefined } : {}),
    ...(viewer && !isOrderStaff(viewer.role) && !(isWorkerRole(viewer.role) && isRunningOrder(source))
      ? { followUpAt: undefined, ...withoutRequestFollowUp(order) }
      : {}),
  };
};

/** A waiting hold request's follow-up time is not the customer's to see either. */
const withoutRequestFollowUp = (order: object) => {
  const requests = (order as { statusRequests?: unknown }).statusRequests;
  return Array.isArray(requests) ? { statusRequests: requests.map((request: object) => ({ ...request, followUpAt: undefined })) } : {};
};

const isWorkerRole = (role?: string | null) => role === UserRole.PROVIDER || role === UserRole.TECHNICIAN;
/** Running (accepted / in progress): a pending order's follow-up is staff's own (Unassigned), not the provider's. */
const isRunningOrder = (order: OrderLike) => order.orderStatus === OrderStatus.ACCEPTED || order.orderStatus === OrderStatus.IN_PROGRESS;

/** Never lets the timing break an order response: an order loaded without the fields it needs gets null. */
function safeTiming(order: object) {
  try {
    return orderTiming(order as TimingSource);
  } catch {
    return null;
  }
}

interface CustomServiceSource {
  bookingDetail?: { customServiceName?: string | null; subServiceName?: string | null } | null;
  service?: { name?: string; nameBn?: string | null; category?: { name?: string } | null } | null;
}

/**
 * An admin's custom order hangs off one hidden service; the names the admin typed are on its booking detail.
 * Every order screen reads `service.name` / `service.category.name`, so those carry the typed names here.
 */
function customServiceView(order: CustomServiceSource) {
  const detail = order.bookingDetail;
  if (!detail?.customServiceName) return { isCustomService: false };
  const subName = detail.subServiceName ?? order.service?.name ?? '';
  return {
    isCustomService: true,
    service: {
      ...order.service,
      name: subName,
      nameBn: subName,
      category: { ...order.service?.category, name: detail.customServiceName },
    },
  };
}

/** Unknown (the customer was not loaded) counts as yes; the completion endpoint checks again. */
const customerCanPayOnline = (order: { customer?: { user?: { isVerified?: boolean | null } | null } | null }) =>
  order.customer?.user?.isVerified !== false;

type ContactSource = {
  customer?: {
    user?: {
      id?: string;
      isVerified?: boolean | null;
      mobileNumber?: string | null;
    } | null;
  } | null;
  provider?: { user?: { id?: string } | null } | null;
  technician?: { user?: { id?: string } | null } | null;
};

/**
 * The customer's number, for the provider or technician doing this job, and only when the customer never verified
 * their number by OTP (owner, 2026-12-10): such a customer cannot be reached in the app the usual way, so whoever
 * is going to them must be able to ring. A verified customer's number is never shown — chat and the in-app call are
 * the way to reach them. Null for everyone else, and before anyone has accepted the order, so a number is never
 * handed to providers who were only offered the job.
 *
 * The field is deliberately not called `mobileNumber`: ContactPrivacyInterceptor masks that key everywhere, and this
 * one is meant to go out whole.
 */
function customerPhoneForWorker(
  order: ContactSource,
  viewer: Viewer,
  isAccepted: boolean,
): string | null {
  if (!isAccepted || !viewer?.id || !isWorkerRole(viewer.role)) return null;
  const isOnThisOrder =
    order.provider?.user?.id === viewer.id ||
    order.technician?.user?.id === viewer.id;
  const customer = order.customer?.user;
  if (!isOnThisOrder || customer?.isVerified !== false) return null;
  return customer.mobileNumber ?? null;
}

/** Adds `assignee` names and `isChatOpen` to every order the orders endpoints return (one order or a list). */
@Injectable()
export class OrderViewInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    // Who asks decides which reviews they may see (blind reviews).
    const viewer = typeof context?.switchToHttp === 'function' ? context.switchToHttp().getRequest<{ user?: Viewer }>()?.user : undefined;
    return next.handle().pipe(
      map((body: unknown) => {
        if (Array.isArray(body)) return body.map((item) => (item && typeof item === 'object' ? addOrderView(item, viewer) : item));
        return body && typeof body === 'object' && 'referenceCode' in body ? addOrderView(body, viewer) : body;
      }),
    );
  }
}
