import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { ROLES_KEY } from '../decorators/roles.decorator';
import {
  COUNSELOR_MAY_KEY,
  CounselorPermissionKey,
  counselorMay,
} from '../counselor-permissions';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context
      .switchToHttp()
      .getRequest<{ user?: { role?: UserRole } }>();
    const user = request.user;

    if (!user || !user.role) {
      throw new ForbiddenException('Access denied: User not authenticated');
    }

    const hasRole = requiredRoles.includes(user.role);

    // A counselor may also pass where the endpoint names a switch the admin turned on (counselor-permissions.ts).
    if (!hasRole && user.role === UserRole.COUNSELOR) {
      const keys = this.reflector.getAllAndOverride<CounselorPermissionKey[]>(
        COUNSELOR_MAY_KEY,
        [context.getHandler(), context.getClass()],
      );
      if (keys?.some((key) => counselorMay(user.role, key))) return true;
    }

    if (!hasRole) {
      throw new ForbiddenException(
        `Access denied: requires one of roles [${requiredRoles.join(', ')}]`,
      );
    }

    return true;
  }
}
