import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';

export type AppRole = 'BUYER' | 'ADMIN';

export interface AuthUser {
  id: string;
  role: AppRole;
}

export const IS_PUBLIC = 'isPublic';
export const ROLES = 'roles';

export const Public = () => SetMetadata(IS_PUBLIC, true);
export const Roles = (...roles: AppRole[]) => SetMetadata(ROLES, roles);

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthUser =>
    ctx.switchToHttp().getRequest<{ user: AuthUser }>().user,
);
