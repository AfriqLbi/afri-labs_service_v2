import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { TokenExpiredError } from 'jsonwebtoken';

import {
  JwtPayload,
  ScopeContext,
} from '../../../shared/types/scope-context.types';
import { ErrorCode } from '../../../shared/types/error-codes';
import { GuestUser } from '../../auth/guards/guest-jwt.guard';

/** Shape of the guest-tracking JWT issued at order creation (design.md §6). */
interface GuestJwtPayload {
  sub: string;
  guestToken: string;
  type: string;
  iat?: number;
  exp?: number;
}

type OrderRequest = Request & {
  guestUser?: GuestUser;
  scopeContext?: ScopeContext;
  user?: JwtPayload;
};

/**
 * Shared token-verification plumbing for the OrdersController route guards.
 *
 * The base class centralises:
 *   - bearer-token extraction
 *   - signature + expiry verification
 *   - guest-token classification (payload.type === 'guest')
 *   - expired-guest-token mapping to HTTP 401 GUEST_TOKEN_EXPIRED (Req 13.4)
 *   - access-token mapping to a request.scopeContext (Req 12.1, 12.2)
 *
 * Subclasses decide how guest tokens and missing tokens are handled per
 * route class (read, write, optional-auth).
 */
abstract class OrderAccessGuardBase implements CanActivate {
  constructor(
    protected readonly jwtService: JwtService,
    protected readonly configService: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<OrderRequest>();

    const token = this.extractToken(request);
    if (token === null) {
      return this.handleMissingToken(request);
    }

    // Unverified decode lets us classify the token before verification so
    // expiry errors can carry the right error code (guest vs access).
    const decoded = this.jwtService.decode(token) as
      | { type?: string }
      | string
      | null;
    const decodedType =
      decoded && typeof decoded === 'object' ? decoded.type : undefined;
    const isGuestToken = decodedType === 'guest';

    let payload: JwtPayload & Partial<GuestJwtPayload>;
    try {
      payload = await this.jwtService.verifyAsync<
        JwtPayload & Partial<GuestJwtPayload>
      >(token, {
        secret: this.configService.get<string>('jwtSecret'),
      });
    } catch (err) {
      if (err instanceof TokenExpiredError) {
        if (isGuestToken) {
          // Requirement 13.4 — expired guest JWT → 401 GUEST_TOKEN_EXPIRED
          throw new HttpException(
            {
              code: ErrorCode.GUEST_TOKEN_EXPIRED,
              message: 'Guest token has expired',
            },
            HttpStatus.UNAUTHORIZED,
          );
        }
        throw new UnauthorizedException({
          code: ErrorCode.UNAUTHORIZED,
          message: 'Invalid or expired access token',
        });
      }
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: 'Invalid token',
      });
    }

    if (isGuestToken) {
      return this.handleGuestToken(request, payload as GuestJwtPayload);
    }

    if (payload.type && payload.type !== 'access') {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: 'Not an access token',
      });
    }

    // Access token — populate the request-scoped caller context exactly as
    // the global ScopeGuard does, so @CurrentUser()/RolesGuard keep working
    // on routes whose authentication this guard performs (Requirement 12.1).
    const scopeCtx: ScopeContext = {
      userId: payload.sub,
      companyId: payload.companyId ?? '',
      countryIds: payload.countryIds ?? [],
      storeIds: payload.storeIds ?? [],
      roles: payload.roles ?? [],
    };
    request.scopeContext = scopeCtx;
    request.user = payload;
    return true;
  }

  /** Behaviour when no Authorization header is present. */
  protected abstract handleMissingToken(request: OrderRequest): boolean;

  /** Behaviour when a verified guest token is presented. */
  protected abstract handleGuestToken(
    request: OrderRequest,
    payload: GuestJwtPayload,
  ): boolean;

  protected extractToken(req: Request): string | null {
    const auth = req.headers['authorization'];
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
      return auth.slice(7);
    }
    return null;
  }
}

/**
 * OrderReadAccessGuard — GET /api/v1/orders/:id
 *
 * Accepts either a regular access JWT (customer/staff) or a guest-tracking
 * JWT. Guest JWTs are only honoured on GET requests (Requirement 13.3);
 * the method check here is defence-in-depth for misrouted writes.
 */
@Injectable()
export class OrderReadAccessGuard extends OrderAccessGuardBase {
  protected handleMissingToken(_request: OrderRequest): boolean {
    throw new UnauthorizedException({
      code: ErrorCode.UNAUTHORIZED,
      message: 'Missing or invalid Authorization header',
    });
  }

  protected handleGuestToken(
    request: OrderRequest,
    payload: GuestJwtPayload,
  ): boolean {
    if (request.method !== 'GET') {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: 'Guest tokens allow read-only access',
      });
    }
    request.guestUser = {
      orderId: payload.sub,
      guestToken: payload.guestToken,
    };
    return true;
  }
}

/**
 * OrderWriteAccessGuard — PATCH /api/v1/orders/:id/cancel (and any future
 * mutating order route).
 *
 * Requires a valid access JWT. A presented guest JWT is rejected with HTTP
 * 403 because guest tokens grant read-only access (Requirement 13.3).
 */
@Injectable()
export class OrderWriteAccessGuard extends OrderAccessGuardBase {
  protected handleMissingToken(_request: OrderRequest): boolean {
    throw new UnauthorizedException({
      code: ErrorCode.UNAUTHORIZED,
      message: 'Missing or invalid Authorization header',
    });
  }

  protected handleGuestToken(
    _request: OrderRequest,
    _payload: GuestJwtPayload,
  ): boolean {
    throw new ForbiddenException({
      code: ErrorCode.FORBIDDEN,
      message: 'Guest tokens allow read-only access',
    });
  }
}

/**
 * OptionalOrderAuthGuard — POST /api/v1/orders
 *
 * Order creation must remain reachable for anonymous guest checkout, so a
 * missing token is allowed through (the service treats the request as a
 * guest order). Authenticated callers get their scopeContext attached so
 * the controller links customerId to the JWT subject (Requirement 24.4).
 * Guest JWTs are rejected with HTTP 403 — creating another order with a
 * tracking token is a write (Requirement 13.3).
 */
@Injectable()
export class OptionalOrderAuthGuard extends OrderAccessGuardBase {
  protected handleMissingToken(_request: OrderRequest): boolean {
    return true;
  }

  protected handleGuestToken(
    _request: OrderRequest,
    _payload: GuestJwtPayload,
  ): boolean {
    throw new ForbiddenException({
      code: ErrorCode.FORBIDDEN,
      message: 'Guest tokens allow read-only access',
    });
  }
}
