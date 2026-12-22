import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import { Request } from "express";
import { TokenExpiredError } from "jsonwebtoken";
import { ErrorCode } from "../../../shared/types/error-codes";

interface GuestJwtPayload {
  sub: string;
  guestToken: string;
  type: string;
  iat?: number;
  exp?: number;
}

export interface GuestUser {
  orderId: string;
  guestToken: string;
}

/**
 * GuestJwtGuard validates JWTs with type=guest that are issued to anonymous
 * customers tracking a single order.
 *
 * Rules:
 *   - Token must be present and have a valid signature                → 401 on failure
 *   - Expired token                                                   → 401 GUEST_TOKEN_EXPIRED
 *   - Token must carry payload.type === 'guest'                       → 401 if not
 *   - Only GET requests are allowed                                   → 403 otherwise
 *   - On success, attaches { orderId, guestToken } to request.guestUser
 */
@Injectable()
export class GuestJwtGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<Request & { guestUser?: GuestUser }>();
    const token = this.extractToken(request);

    if (!token) {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Guest token missing",
      });
    }

    let payload: GuestJwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<GuestJwtPayload>(token, {
        secret: this.configService.get<string>("jwtSecret"),
      });
    } catch (err) {
      if (err instanceof TokenExpiredError) {
        throw new HttpException(
          {
            code: ErrorCode.GUEST_TOKEN_EXPIRED,
            message: "Guest token has expired",
          },
          HttpStatus.UNAUTHORIZED,
        );
      }
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Guest token invalid",
      });
    }

    if (payload.type !== "guest") {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Not a guest token",
      });
    }

    // Guest tokens allow read-only access only
    if (request.method !== "GET") {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: "Guest tokens allow read-only access",
      });
    }

    request.guestUser = {
      orderId: payload.sub,
      guestToken: payload.guestToken,
    };

    return true;
  }

  private extractToken(req: Request): string | null {
    const auth = req.headers["authorization"];
    if (auth?.startsWith("Bearer ")) return auth.slice(7);
    return null;
  }
}
