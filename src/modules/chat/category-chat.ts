/**
 * Which ChatSession row an order's chat lives in.
 *
 * A client has two kinds of row (ChatSession.directPartnerId, owner 2026-12-31): their own chat for a main
 * service, which every order of that service is a tab inside, and a direct thread with one partner, opened
 * from the Inbox, which never holds an order. Everything on the order side means the first kind, so the
 * question is asked here once instead of in the five places that used to name the old unique key.
 */

/** `directPartnerId` of the client's own chat for a main service. A direct thread holds a user id instead. */
export const CATEGORY_CHAT = '';

/** The client's own chat for one main service. */
export const categoryChatWhere = (
  clientProfileId: string,
  categoryId: string,
) => ({ clientProfileId, categoryId, directPartnerId: CATEGORY_CHAT });
