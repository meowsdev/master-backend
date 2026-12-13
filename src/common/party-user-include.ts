/**
 * The provider + customer rows together with the few user columns the chat-side screens show.
 *
 * `active-chat-slot` and `customer-retention` each carried this same 26-line `includeRelations()`
 * block; they are the two places that list a provider-customer pair, so the shape is shared and the
 * extra relation (`service`) stays with the module that needs it.
 */
export const PARTY_USER_SELECT = {
  id: true,
  name: true,
  mobileNumber: true,
  role: true,
  status: true,
} as const;

export const PROVIDER_AND_CUSTOMER_INCLUDE = {
  provider: { include: { user: { select: PARTY_USER_SELECT } } },
  customer: { include: { user: { select: PARTY_USER_SELECT } } },
} as const;
