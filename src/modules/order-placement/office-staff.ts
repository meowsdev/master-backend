import { ForbiddenException } from '@nestjs/common';
import { isOrderStaff } from '../auth/role-policy';

/**
 * Office staff never own an order (owner, 2026-12-08): they book for a customer by phone on the admin routes.
 * The customer's own routes (cart, custom, single) refuse them, so a staff account never becomes a customer.
 */
export function assertNotOfficeStaff(user: { role: string }) {
  if (isOrderStaff(user.role)) {
    throw new ForbiddenException("Office staff can't order for themselves: book it for the customer with their phone number");
  }
}
