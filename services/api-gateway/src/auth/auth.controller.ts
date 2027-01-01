import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { status } from '@grpc/grpc-js';
import { SkipThrottle, ThrottlerGuard } from '@nestjs/throttler';
import {
  type AuthTokens,
  type IdentityServiceClient,
  Role,
  type User,
} from '@ticketing/contracts/identity/v1';
import { ENV, Public, ZodValidationPipe } from '@ticketing/platform';
import type { Request, Response } from 'express';
import { firstValueFrom } from 'rxjs';
import { z } from 'zod';
import type { GatewayEnv } from '../env.js';
import { clearAuthCookies, REFRESH_COOKIE, setAuthCookies } from './auth-cookies.js';
import { type AppRole, type AuthUser, CurrentUser } from './decorators.js';

export const IDENTITY_CLIENT = Symbol('IDENTITY_CLIENT');

const credentials = z.object({ email: z.email(), password: z.string().min(1) });
type Credentials = z.infer<typeof credentials>;

// identity answered and said no (as opposed to being unreachable).
const isRejection = (e: unknown) => (e as { code?: unknown } | null)?.code === status.UNAUTHENTICATED;

const toAppRole = (r: Role): AppRole => (r === Role.ROLE_ADMIN ? 'ADMIN' : 'BUYER');

const toUser = (user: User) => ({ id: user.id, email: user.email, role: toAppRole(user.role) });

const toUserFromTokens = ({ user }: AuthTokens) => {
  if (!user) throw new Error('identity returned tokens without a user');
  return toUser(user);
};

@Controller('auth')
@UseGuards(ThrottlerGuard)
export class AuthController {
  constructor(
    @Inject(IDENTITY_CLIENT) private readonly identity: IdentityServiceClient,
    @Inject(ENV) private readonly env: GatewayEnv,
  ) {}

  @Public()
  @Post('register')
  async register(
    @Body(new ZodValidationPipe(credentials)) body: Credentials,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.reply(res, await firstValueFrom(this.identity.register(body)));
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(credentials)) body: Credentials,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.reply(res, await firstValueFrom(this.identity.login(body)));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const refreshToken = (req.cookies as Record<string, string | undefined> | undefined)?.[
      REFRESH_COOKIE
    ];
    if (!refreshToken) throw new UnauthorizedException();
    try {
      return this.reply(res, await firstValueFrom(this.identity.refresh({ refreshToken })));
    } catch (e) {
      // Only a rejection clears: identity being down must not log the user out. Dead cookies would loop /me 401 → /refresh 401.
      if (isRejection(e)) clearAuthCookies(res, this.env.COOKIE_SECURE);
      throw e;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const refreshToken = (req.cookies as Record<string, string | undefined> | undefined)?.[
      REFRESH_COOKIE
    ];
    // Clear first: the user must end up logged out even when identity is down or rejects the token.
    clearAuthCookies(res, this.env.COOKIE_SECURE);
    if (refreshToken) await firstValueFrom(this.identity.logout({ refreshToken }));
  }

  // A read-only session probe the web header runs on load; the 10/min limit is meant for credential endpoints.
  @SkipThrottle()
  @Get('me')
  async me(@CurrentUser() { id }: AuthUser) {
    const user = await firstValueFrom(this.identity.getUser({ userId: id }));
    return toUser(user);
  }

  private reply(res: Response, tokens: AuthTokens) {
    setAuthCookies(res, tokens, this.env.COOKIE_SECURE);
    return { user: toUserFromTokens(tokens) };
  }
}
