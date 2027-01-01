import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import { IS_PUBLIC, Public } from '@ticketing/platform';

export { IS_PUBLIC, Public };

export type AppRole = 'BUYER' | 'ADMIN';

export interface AuthUser {
  id: string;
  role: AppRole;
}

export const ROLES = 'roles';

export const Roles = (...roles: AppRole[]) => SetMetadata(ROLES, roles);

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser =>
    ctx.switchToHttp().getRequest<{ user: AuthUser }>().user,
);
