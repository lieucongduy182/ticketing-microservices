import {
  type CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TOKEN_AUDIENCE, TOKEN_ISSUER } from '@ticketing/contracts';
import { errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { IS_PUBLIC } from '@ticketing/platform';
import { type AppRole, type AuthUser, ROLES } from './decorators.js';

/** Injection token for the key resolver: remote JWKS in production, a local set in tests. */
export const JWKS = Symbol('JWKS');

export const ACCESS_COOKIE = 'access_token';

interface AuthRequest {
  headers: { authorization?: string };
  cookies?: Record<string, string | undefined>;
  user?: AuthUser;
}

const tokenOf = (req: AuthRequest): string | undefined => {
  const [scheme, bearer] = req.headers.authorization?.split(' ') ?? [];
  return scheme === 'Bearer' && bearer ? bearer : req.cookies?.[ACCESS_COOKIE];
};

// The token may be fine when we could not fetch identity's keys, so that is 503, not 401. jose throws
// a bare JOSEError for a non-200 JWKS response and a plain TypeError for a network failure.
const isKeyRetrievalFailure = (e: unknown): boolean =>
  !(e instanceof errors.JOSEError) ||
  e.constructor === errors.JOSEError ||
  e instanceof errors.JWKSTimeout ||
  e instanceof errors.JWKSInvalid;

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(JWKS) private readonly keys: JWTVerifyGetKey,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const req = ctx.switchToHttp().getRequest<AuthRequest>();
    const token = tokenOf(req);
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) {
      // Public routes may still personalise for a signed-in caller; any failure means anonymous, never 401/503.
      if (token) req.user = await this.verify(token).catch(() => undefined);
      return true;
    }
    if (!token) throw new UnauthorizedException();

    const user = await this.verify(token);
    const roles = this.reflector.getAllAndOverride<AppRole[] | undefined>(ROLES, targets);
    if (roles && !roles.includes(user.role)) throw new ForbiddenException();

    req.user = user;
    return true;
  }

  private async verify(token: string): Promise<AuthUser> {
    try {
      const { payload } = await jwtVerify(token, this.keys, {
        algorithms: ['RS256'],
        issuer: TOKEN_ISSUER,
        audience: TOKEN_AUDIENCE,
        // jose only checks exp when present; a token that never expires must not pass.
        requiredClaims: ['exp'],
      });
      if (!payload.sub || (payload.role !== 'BUYER' && payload.role !== 'ADMIN'))
        throw new UnauthorizedException();
      return { id: payload.sub, role: payload.role };
    } catch (e) {
      if (e instanceof UnauthorizedException) throw e;
      if (isKeyRetrievalFailure(e)) throw new ServiceUnavailableException();
      throw new UnauthorizedException();
    }
  }
}
