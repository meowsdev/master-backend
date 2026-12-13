/**
 * The partner + client rows together with the few user columns the chat-side screens show.
 *
 * `active-chat-slot` and `client-retention` each carried this same 26-line `includeRelations()`
 * block; they are the two places that list a partner-client pair, so the shape is shared and the
 * extra relation (`service`) stays with the module that needs it.
 */
export const PARTY_USER_SELECT = {
  id: true,
  name: true,
  mobileNumber: true,
  role: true,
  status: true,
} as const;

export const PARTNER_AND_CLIENT_INCLUDE = {
  partner: { include: { user: { select: PARTY_USER_SELECT } } },
  client: { include: { user: { select: PARTY_USER_SELECT } } },
} as const;
