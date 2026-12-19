import { ForbiddenException } from '@nestjs/common';
import { isOrderStaff } from '../auth/role-policy';

/**
 * Office staff never own an order (owner, 2026-12-08): they book for a client by phone on the admin routes.
 * The client's own routes (cart, custom, single) refuse them, so a staff account never becomes a client.
 */
export function assertNotOfficeStaff(user: { role: string }) {
  if (isOrderStaff(user.role)) {
    throw new ForbiddenException(
      "Office staff can't order for themselves: book it for the client with their phone number",
    );
  }
}
