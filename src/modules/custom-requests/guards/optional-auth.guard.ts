import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';

import {
  JwtPayload,
  ScopeContext,
} from '../../../shared/types/scope-context.types';
import { ErrorCode } from '../../../shared/types/error-codes';

type CustomRequestRouteRequest = Request & {
  scopeContext?: ScopeContext;
};

/**
 * OptionalCustomAuthGuard — POST /api/v1/custom-requests (Requirement 3.1).
 *
 * Custom-request submission must remain reachable for anonymous guests
 * (guestEmail path), so a missing Authorization header is allowed through
 * and the request is treated as a guest submission. Authenticated callers
 * get their scopeContext attached exactly as ScopeGuard does, so the
 * controller can link `customerId` to the JWT subject.
 *
 * Non-access tokens (e.g. guest order-tracking JWTs) are rejected with
 * HTTP 403 — they grant read-only order tracking, not request submission.
 *
 * Modelled on OptionalOrderAuthGuard in the Orders module; kept local to
 * this module because the Orders guard is order-specific.
 */
@Injectable()
export class OptionalCustomAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<CustomRequestRouteRequest>();

    const token = this.extractToken(request);
    if (token === null) {
      // Anonymous guest submission — allowed (Requirement 3.1).
      return true;
    }

    let payload: JwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(token, {
        secret: this.configService.get<string>('jwtSecret'),
      });
    } catch {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: 'Invalid or expired access token',
      });
    }

    if (payload.type && payload.type !== 'access') {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: 'Guest tokens allow read-only access',
      });
    }

    // Access token — attach the caller context so @CurrentUser() resolves.
    request.scopeContext = {
      userId: payload.sub,
      companyId: payload.companyId,
      countryIds: payload.countryIds ?? [],
      storeIds: payload.storeIds ?? [],
      roles: payload.roles ?? [],
    };

    return true;
  }

  private extractToken(req: Request): string | null {
    const auth = req.headers['authorization'];
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      return auth.slice(7);
    }
    return null;
  }
}
