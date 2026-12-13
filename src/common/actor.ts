import type { UserRole } from '@prisma/client';

/**
 * Who is making the request. `JwtStrategy.validate` reads the user row fresh on every request and puts
 * it on `req.user`; controllers pass it down and services decide with it.
 *
 * Before this file, 22 controllers declared their own `AuthenticatedRequest` and 7 services their own
 * `Actor`, in four slightly different shapes — some typing `role` as `UserRole`, some as
 * `UserRole | string`, some leaving it out. Handing one to the other then needed a cast, and a cast is
 * exactly where a wrong role check hides. One shape, declared once.
 *
 * `role` is `UserRole`, not `UserRole | string`, because it does not come from the JWT: the strategy
 * selects it from the `User` row on every request, so it is always a value the enum lists. Narrow
 * further with the helpers in `modules/auth/role-policy.ts` — never with a cast.
 */
export interface Actor {
  id: string;
  role: UserRole;
}

/** An Express request that passed `JwtAuthGuard`, so `user` is always set. */
export interface AuthenticatedRequest {
  user: Actor & {
    name?: string | null;
    mobileNumber?: string | null;
    email?: string | null;
    status?: string | null;
    isVerified?: boolean | null;
  };
}
