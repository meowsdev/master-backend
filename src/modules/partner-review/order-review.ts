import { ModerationStatus, ReviewSide, UserStatus } from '@prisma/client';

/*
 * One OrderReview row, seen as the app has always seen it.
 *
 * PartnerReview and ClientRating became one table told apart by `side` (see the model's comment in
 * schema.prisma). The app's own words for them did not change: an order still carries a `partnerReview` object
 * and a `clientRating` object, with the field names they always had. This file is the only place that turns a
 * row into one of those, so the names live in one place instead of in every service.
 */

/** Every column of a review, as the order include fetches them. */
export interface OrderReviewRow {
  id: string;
  orderId: string;
  side: ReviewSide;
  partnerId: string | null;
  clientId: string;
  ratedById: string | null;
  rating: number;
  comment: string | null;
  partnerRating: number | null;
  continueWithPartner: boolean;
  isPublic: boolean;
  moderationStatus: ModerationStatus;
  status: UserStatus;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The client's review of the partner out of a list of an order's reviews. */
export const partnerReviewOf = <T extends { side: ReviewSide }>(
  reviews: T[] | null | undefined,
): T | null =>
  reviews?.find((row) => row.side === ReviewSide.OF_PARTNER) ?? null;

/** The partner side's rating of the client out of a list of an order's reviews. */
export const clientRatingOf = <T extends { side: ReviewSide }>(
  reviews: T[] | null | undefined,
): T | null =>
  reviews?.find((row) => row.side === ReviewSide.OF_CLIENT) ?? null;

/** The client's review of the partner, under the names the app reads (`clientRating` here is the stars). */
export const partnerReviewView = (row: OrderReviewRow) => ({
  id: row.id,
  orderId: row.orderId,
  partnerId: row.partnerId,
  clientId: row.clientId,
  clientRating: row.rating,
  partnerRating: row.partnerRating,
  reviewComment: row.comment,
  continueWithPartner: row.continueWithPartner,
  isPublic: row.isPublic,
  moderationStatus: row.moderationStatus,
  status: row.status,
  publishedAt: row.publishedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/** The partner side's rating of the client, as the order has always sent it. */
export const clientRatingView = (
  row: Pick<OrderReviewRow, 'rating' | 'comment' | 'createdAt' | 'publishedAt'>,
) => ({
  rating: row.rating,
  comment: row.comment,
  createdAt: row.createdAt,
  publishedAt: row.publishedAt,
});
