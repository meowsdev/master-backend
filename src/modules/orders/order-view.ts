import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { OrderStatus, ServiceKind, UserRole } from '@prisma/client';
import { map } from 'rxjs';
import { isOrderChatOpen } from '../chat/order-chat-policy';
import {
  countsAgainstAllowance,
  revisionDeadline,
  revisionsAllowedFor,
} from '../service-revision/revision-window';
import { orderTiming, TimingSource } from '../order-timing/timing-rules';
import { isOrderStaff } from '../auth/role-policy';
import { reviewWindowEndsAt } from '../partner-review/review-publishing';
import {
  clientRatingOf,
  clientRatingView,
  OrderReviewRow,
  partnerReviewOf,
  partnerReviewView,
} from '../partner-review/order-review';

/** Stamp the moment an order is completed; it starts the revision window. Empty for other statuses. */
export function completionStamp(status?: OrderStatus | string) {
  return status === OrderStatus.COMPLETED ? { completedAt: new Date() } : {};
}

/** Stamp the moment a PENDING order is first taken (accepted or started). Empty for every other change. */
export function acceptanceStamp(
  currentStatus: OrderStatus | string,
  newStatus?: OrderStatus | string,
) {
  const isTaken =
    newStatus === OrderStatus.ACCEPTED || newStatus === OrderStatus.IN_PROGRESS;
  return currentStatus === OrderStatus.PENDING && isTaken
    ? { acceptedAt: new Date() }
    : {};
}

/**
 * A completed order the client has not reviewed yet keeps its tab (so the payment result and
 * the review card stay visible) for as long as the warranty window lasts. Chat itself stays closed.
 */
export function isReviewPending(order: {
  orderStatus?: OrderStatus;
  partnerReview?: unknown;
  completedAt?: Date | null;
}): boolean {
  if (order.orderStatus !== OrderStatus.COMPLETED || order.partnerReview)
    return false;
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
  specialist?: { user?: NamedUser | null } | null;
  partner?: { companyName?: string | null; user?: NamedUser | null } | null;
}

export interface AssigneeLabels {
  /** "@hamid115", or null when no specialist is assigned. */
  specialist: string | null;
  /** Company name (it has priority) or else "@username"; null when no partner is known. */
  partner: string | null;
  /** The one name to show first: the specialist, or with none the partner. */
  primary: string | null;
  /** "@manik05": the partner's username. */
  partnerUsername: string | null;
  /** The partner's company name; their own name when they have no company. */
  partnerName: string | null;
}

const NO_ASSIGNEE: AssigneeLabels = {
  specialist: null,
  partner: null,
  primary: null,
  partnerUsername: null,
  partnerName: null,
};

/** An order counts as accepted once a partner took it; before that nobody's name is shown. */
export function isOrderAccepted(order: {
  orderStatus?: OrderStatus;
  acceptedAt?: Date | null;
}): boolean {
  if (order.acceptedAt) return true;
  const status = order.orderStatus;
  return (
    status === OrderStatus.ACCEPTED ||
    status === OrderStatus.IN_PROGRESS ||
    status === OrderStatus.COMPLETED ||
    status === OrderStatus.DISPUTED
  );
}

export function buildAssigneeLabels(
  order: AssigneeSource,
  isAccepted = true,
): AssigneeLabels {
  // The client sees only the order id until a partner accepts.
  if (!isAccepted) return NO_ASSIGNEE;

  const specialistUsername = order.specialist?.user?.username;
  const specialist = specialistUsername ? `@${specialistUsername}` : null;

  const company = order.partner?.companyName?.trim();
  const partnerUsername = order.partner?.user?.username;
  const partner = company || (partnerUsername ? `@${partnerUsername}` : null);

  const partnerName = company || order.partner?.user?.name?.trim() || null;

  return {
    specialist,
    partner,
    primary: specialist ?? partner,
    partnerUsername: partnerUsername ? `@${partnerUsername}` : null,
    partnerName,
  };
}

/** Shown on the client's order tab once a partner has accepted: who is coming, and from where. */
export interface AssignmentCard {
  /** SPECIALIST when one is assigned, otherwise the partner handles the job personally. */
  role: 'SPECIALIST' | 'PARTNER';
  name: string | null;
  photoUrl: string | null;
  workshopAddress: string | null;
  shopName: string | null;
  /** The partner and the specialist each, so the card can name both and open their profiles. Optional (additive). */
  partner?: { userId: string | null; name: string | null } | null;
  specialist?: { userId: string | null; name: string | null } | null;
}

const personOf = (user?: NamedUser | null) =>
  user
    ? { userId: user.id ?? null, name: user.name ?? user.username ?? null }
    : null;

/**
 * Only clients-safe fields: no phone numbers, wallet or KYC. Shown from the moment a partner has the order
 * (accepted, or assigned by an admin) and kept afterwards, also when it is later cancelled: it is part of the chat's
 * history. Null while the order is only offered (the partner on a pending row is a stand-in).
 */
export function buildAssignmentCard(
  order: AssigneeSource & {
    orderStatus?: OrderStatus;
    acceptedAt?: Date | null;
  },
): AssignmentCard | null {
  const isAccepted =
    order.orderStatus &&
    order.orderStatus !== OrderStatus.PENDING &&
    (order.orderStatus !== OrderStatus.CANCELLED || Boolean(order.acceptedAt));
  if (!isAccepted) return null;

  const specialistUser = order.specialist?.user;
  const partnerUser = order.partner?.user;
  const worker = specialistUser ?? partnerUser;
  if (!worker) return null;

  return {
    role: specialistUser ? 'SPECIALIST' : 'PARTNER',
    name: worker.name ?? worker.username ?? null,
    photoUrl: worker.profilePhoto ?? partnerUser?.profilePhoto ?? null,
    workshopAddress: partnerUser?.addresses?.[0]?.addressText ?? null,
    shopName: order.partner?.companyName?.trim() || null,
    partner: personOf(partnerUser),
    specialist: personOf(specialistUser),
  };
}

type OrderLike = AssigneeSource & {
  serviceKind?: ServiceKind;
  revisionAllowance?: number | null;
  orderStatus?: OrderStatus;
  partnerReview?: unknown;
  completedAt?: Date | null;
  acceptedAt?: Date | null;
} & Partial<Parameters<typeof isOrderChatOpen>[0]>;

type Viewer = { id?: string; role?: string } | undefined;
type ReviewSource = {
  orderStatus?: OrderStatus;
  completedAt?: Date | null;
  reviews?: OrderReviewRow[] | null;
};

/**
 * Blind reviews (review-publishing.ts): each side sees its own review, and the other side's only once published.
 * Staff see both (the app labels the unpublished ones). Anyone else (no role) sees only published ones.
 * `counterpartReviewed` tells a side the other one has reviewed (not what), so they know theirs unlocks it.
 */
function reviewView(order: ReviewSource, viewer: Viewer) {
  if (!('reviews' in order)) return {};
  const windowEndsAt = reviewWindowEndsAt(order)?.toISOString() ?? null;
  const review = partnerReviewOf(order.reviews);
  const rating = clientRatingOf(order.reviews);
  // The stored rows never go out as they are: both sides sit in one list now, so sending it would hand each side
  // the other's unpublished review. They go out only as the two objects below, each already filtered.
  const both = {
    reviews: undefined,
    partnerReview: review ? partnerReviewView(review) : null,
    clientRating: rating ? clientRatingView(rating) : null,
  };
  if (viewer?.role && isOrderStaff(viewer.role))
    return { reviewWindowEndsAt: windowEndsAt, ...both };
  const isClient = viewer?.role === UserRole.CLIENT;
  const isWorker =
    viewer?.role === UserRole.PARTNER || viewer?.role === UserRole.SPECIALIST;
  return {
    ...both,
    reviewWindowEndsAt: windowEndsAt,
    partnerReview: isClient || review?.publishedAt ? both.partnerReview : null,
    clientRating: isWorker || rating?.publishedAt ? both.clientRating : null,
    counterpartReviewed: isClient
      ? Boolean(rating)
      : isWorker
        ? Boolean(review)
        : false,
  };
}

/** Who is on an order, for the avatar row in the chat header and on the order card. */
export type OrderPersonRole =
  'CLIENT' | 'PARTNER' | 'SPECIALIST' | 'COUNSELOR' | 'ADMIN';

export interface OrderPerson {
  userId: string;
  role: OrderPersonRole;
  name: string | null;
  photoUrl: string | null;
}

type OfficeUser = NamedUser & { role?: string | null };

interface PeopleSource {
  client?: { user?: NamedUser | null } | null;
  partner?: { companyName?: string | null; user?: NamedUser | null } | null;
  specialist?: { user?: NamedUser | null } | null;
  counselor?: OfficeUser | null;
  createdBy?: OfficeUser | null;
}

/**
 * The order's people, each with the id their profile is opened by (owner, 2026-12-10). The client is in it for
 * everyone, and the partner and specialist once one has really taken the order (isAccepted). Who in the office looks after the
 * order (the counselor, and an office account that made it) is office information: staff see it, so do the partner
 * and specialist on the order (they need their counselor to hand a client over), never the client.
 */
export function buildOrderPeople(
  order: PeopleSource,
  viewer: Viewer,
  isAccepted = true,
): OrderPerson[] {
  const people: OrderPerson[] = [];
  const add = (
    role: OrderPersonRole,
    user: NamedUser | null | undefined,
    name?: string | null,
  ) => {
    if (!user?.id) return;
    people.push({
      userId: user.id,
      role,
      name: name || user.name || user.username || null,
      photoUrl: user.profilePhoto ?? null,
    });
  };

  add('CLIENT', order.client?.user);
  /*
   * Until a partner takes the order, the row's partner is only a stand-in the database needs (an Unassigned or
   * offered order has nobody). Nobody from the partner side goes on the avatar row then (owner, 2026-12-10): staff
   * add the partner later, and until then the row is the office and the client.
   */
  if (isAccepted) {
    add(
      'PARTNER',
      order.partner?.user,
      order.partner?.companyName?.trim() || null,
    );
    add('SPECIALIST', order.specialist?.user);
  }

  const isStaffViewer = Boolean(
    viewer?.role && isOrderStaff(viewer.role as UserRole),
  );
  const isWorkerOnOrder =
    isWorkerRole(viewer?.role) &&
    Boolean(viewer?.id) &&
    (order.partner?.user?.id === viewer?.id ||
      order.specialist?.user?.id === viewer?.id);
  if (!isStaffViewer && !isWorkerOnOrder) return people;

  add('COUNSELOR', order.counselor);
  const creator = order.createdBy;
  const isOfficeCreator = Boolean(
    creator?.role && isOrderStaff(creator.role as UserRole),
  );
  if (creator?.id && isOfficeCreator && creator.id !== order.counselor?.id)
    add('ADMIN', creator);
  return people;
}

/** The creator's name only, as every role has always received it: never their id, photo or role. */
function creatorView(order: object) {
  if (!('createdBy' in order)) return {};
  const creator = (order as { createdBy?: OfficeUser | null }).createdBy;
  return { createdBy: creator ? { name: creator.name ?? null } : null };
}

/**
 * The free revisions of a digital order, for both sides to see (owner, 2026-12-29): how many the order includes
 * and how many of them the client has already used. Only the deliver → send back loop counts; the 7-day warranty
 * is the guarantee, not an iteration. A Home & Field order gets neither field, exactly as before.
 */
function digitalRevisionView(order: {
  serviceKind?: ServiceKind;
  revisionAllowance?: number | null;
  revisions?: { warrantyExpiresAt?: Date | null }[] | null;
}) {
  if (order.serviceKind !== ServiceKind.DIGITAL || !order.revisions) return {};
  return {
    revisionsAllowed: revisionsAllowedFor({
      revisionAllowance: order.revisionAllowance ?? null,
    }),
    revisionsUsed: order.revisions.filter((revision) =>
      countsAgainstAllowance({
        warrantyExpiresAt: revision.warrantyExpiresAt ?? null,
      }),
    ).length,
  };
}

const addOrderView = <T extends object>(order: T, viewer?: Viewer) => {
  const source = order as OrderLike;
  return {
    ...order,
    assignee: buildAssigneeLabels(source, isOrderAccepted(source)),
    assignmentCard: buildAssignmentCard(source),
    // Needs orderStatus + revisions; list endpoints include both.
    // False while the order is only offered to partners: the partner on the row is a stand-in until someone accepts.
    isAccepted: isOrderAccepted(source),
    isReviewPending: isReviewPending(source),
    isChatOpen:
      source.orderStatus && source.revisions
        ? isOrderChatOpen({
            orderStatus: source.orderStatus,
            revisions: source.revisions,
            isOnHold: (source as { isOnHold?: boolean | null }).isOnHold,
            unservedAt: (source as { unservedAt?: Date | null }).unservedAt,
          })
        : undefined,
    /** Last moment the client (or an admin) may send it back for revision: 7 days after completion. */
    revisionDeadline: revisionDeadline(source)?.toISOString() ?? null,
    ...digitalRevisionView(order),
    /** False when the client has not verified their number by OTP: the partner can only take cash. */
    canPayOnline: clientCanPayOnline(order),
    /** The unverified client's number, for the partner / specialist on this order only; null otherwise. */
    clientPhoneForWorker: clientPhoneForWorker(
      order,
      viewer,
      isOrderAccepted(source),
    ),
    /** Arrival / work deadlines and lateness (order-timing); null for untimed or untaken orders. */
    timing: safeTiming(order),
    /** The avatar row's people (header and order card), each already filtered for this viewer. */
    people: buildOrderPeople(order, viewer, isOrderAccepted(source)),
    // The counselor relation is only loaded to build `people`; it never goes out on its own.
    counselor: undefined,
    ...creatorView(order),
    ...customServiceView(order),
    ...reviewView(order, viewer),
    // Which counselor looks after the order is office information: staff only. The follow-up time is for staff and
    // the order's partner / specialist (their hold's follow-up; owner, 2026-12-08), never the client.
    ...(viewer && !isOrderStaff(viewer.role)
      ? { counselorId: undefined, followUpByWorker: undefined }
      : {}),
    ...(viewer &&
    !isOrderStaff(viewer.role) &&
    !(isWorkerRole(viewer.role) && isRunningOrder(source))
      ? { followUpAt: undefined, ...withoutRequestFollowUp(order) }
      : {}),
  };
};

/** A waiting hold request's follow-up time is not the client's to see either. */
const withoutRequestFollowUp = (order: object) => {
  const requests = (order as { statusRequests?: unknown }).statusRequests;
  return Array.isArray(requests)
    ? {
        statusRequests: requests.map((request: object) => ({
          ...request,
          followUpAt: undefined,
        })),
      }
    : {};
};

const isWorkerRole = (role?: string | null) =>
  role === UserRole.PARTNER || role === UserRole.SPECIALIST;
/** Running (accepted / in progress): a pending order's follow-up is staff's own (Unassigned), not the partner's. */
const isRunningOrder = (order: OrderLike) =>
  order.orderStatus === OrderStatus.ACCEPTED ||
  order.orderStatus === OrderStatus.IN_PROGRESS;

/** Never lets the timing break an order response: an order loaded without the fields it needs gets null. */
function safeTiming(order: object) {
  try {
    return orderTiming(order as TimingSource);
  } catch {
    return null;
  }
}

interface CustomServiceSource {
  bookingDetail?: {
    customServiceName?: string | null;
    subServiceName?: string | null;
  } | null;
  service?: {
    name?: string;
    nameBn?: string | null;
    category?: { name?: string } | null;
  } | null;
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

/** Unknown (the client was not loaded) counts as yes; the completion endpoint checks again. */
const clientCanPayOnline = (order: {
  client?: { user?: { isVerified?: boolean | null } | null } | null;
}) => order.client?.user?.isVerified !== false;

type ContactSource = {
  client?: {
    user?: {
      id?: string;
      isVerified?: boolean | null;
      mobileNumber?: string | null;
    } | null;
  } | null;
  partner?: { user?: { id?: string } | null } | null;
  specialist?: { user?: { id?: string } | null } | null;
};

/**
 * The client's number, for the partner or specialist doing this job, and only when the client never verified
 * their number by OTP (owner, 2026-12-10): such a client cannot be reached in the app the usual way, so whoever
 * is going to them must be able to ring. A verified client's number is never shown — chat and the in-app call are
 * the way to reach them. Null for everyone else, and before anyone has accepted the order, so a number is never
 * handed to partners who were only offered the job.
 *
 * The field is deliberately not called `mobileNumber`: ContactPrivacyInterceptor masks that key everywhere, and this
 * one is meant to go out whole.
 */
function clientPhoneForWorker(
  order: ContactSource,
  viewer: Viewer,
  isAccepted: boolean,
): string | null {
  if (!isAccepted || !viewer?.id || !isWorkerRole(viewer.role)) return null;
  const isOnThisOrder =
    order.partner?.user?.id === viewer.id ||
    order.specialist?.user?.id === viewer.id;
  const client = order.client?.user;
  if (!isOnThisOrder || client?.isVerified !== false) return null;
  return client.mobileNumber ?? null;
}

/** Adds `assignee` names and `isChatOpen` to every order the orders endpoints return (one order or a list). */
@Injectable()
export class OrderViewInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    // Who asks decides which reviews they may see (blind reviews).
    const viewer =
      typeof context?.switchToHttp === 'function'
        ? context.switchToHttp().getRequest<{ user?: Viewer }>()?.user
        : undefined;
    return next.handle().pipe(
      map((body: unknown) => {
        if (Array.isArray(body))
          return body.map((item) =>
            item && typeof item === 'object'
              ? addOrderView(item, viewer)
              : item,
          );
        return body && typeof body === 'object' && 'referenceCode' in body
          ? addOrderView(body, viewer)
          : body;
      }),
    );
  }
}
