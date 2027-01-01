import { Controller } from '@nestjs/common';
import {
  type AuthTokens,
  type IdentityServiceController,
  IdentityServiceControllerMethods,
  type LoginRequest,
  type LogoutRequest,
  type LogoutResponse,
  type RefreshRequest,
  type RegisterRequest,
  Role as ProtoRole,
} from '@ticketing/contracts/identity/v1';
import { type AuthResult, AuthService } from '../../application/auth.service.js';
import type { Role } from '../../domain/user.js';

const ROLES: Record<Role, ProtoRole> = { BUYER: ProtoRole.ROLE_BUYER, ADMIN: ProtoRole.ROLE_ADMIN };
const toProtoRole = (r: Role): ProtoRole => ROLES[r];

const toProto = (r: AuthResult): AuthTokens => ({
  accessToken: r.accessToken,
  accessExpiresInSeconds: r.accessExpiresInSeconds,
  refreshToken: r.refreshToken,
  refreshExpiresAt: r.refreshExpiresAt.toISOString(),
  user: { id: r.user.id, email: r.user.email, role: toProtoRole(r.user.role) },
});

@Controller()
@IdentityServiceControllerMethods()
export class IdentityGrpcController implements IdentityServiceController {
  constructor(private readonly auth: AuthService) {}

  async register(req: RegisterRequest): Promise<AuthTokens> {
    return toProto(await this.auth.register(req));
  }

  async login(req: LoginRequest): Promise<AuthTokens> {
    return toProto(await this.auth.login(req));
  }

  async refresh(req: RefreshRequest): Promise<AuthTokens> {
    return toProto(await this.auth.refresh(req.refreshToken));
  }

  async logout(req: LogoutRequest): Promise<LogoutResponse> {
    await this.auth.logout(req.refreshToken);
    return {};
  }
}
