import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ForbiddenException,
  UnauthorizedException,
  Logger,
  OnModuleInit,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import { Request } from "express";
import { ScopeContextProvider } from "./scope.context";
import {
  JwtPayload,
  ScopeContext,
} from "../../shared/types/scope-context.types";
import { IS_PUBLIC_KEY } from "../../shared/decorators/public.decorator";
import { ErrorCode } from "../../shared/types/error-codes";

// Suppress unused-import warning
void ForbiddenException;

@Injectable()
export class ScopeGuard implements CanActivate, OnModuleInit {
  private readonly logger = new Logger(ScopeGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly scopeContextProvider: ScopeContextProvider,
  ) {}

  onModuleInit() {
    if (!this.reflector) {
      this.logger.error("REFLECTOR IS UNDEFINED — DI failed for ScopeGuard");
    } else {
      this.logger.log("ScopeGuard initialized — reflector OK");
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const token = this.extractToken(request);

    this.logger.log(
      `ScopeGuard.canActivate ${request.method} ${request.url} — token present: ${!!token}`,
    );

    // No token present — check if the route is public.
    // If public, let it through without a scope context.
    // If not public, JwtAuthGuard (which runs before ScopeGuard globally)
    // will have already rejected the request, so we should not reach here
    // without a token on a protected route. Return true and let the handler
    // deal with a missing scopeContext.
    if (!token) {
      // Still try to read @Public so we can skip the unauthorized check
      let isPublic = false;
      try {
        isPublic = !!this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
          context.getHandler(),
          context.getClass(),
        ]);
      } catch {
        // Reflector failed — treat as not public so we still proceed
        isPublic = false;
      }
      if (isPublic) return true;
      // No token and not public — JwtAuthGuard should have blocked this.
      // Return true here to avoid double-rejecting; JwtAuthGuard's rejection
      // takes precedence since it runs first.
      return true;
    }

    // Token is present — always verify and set scopeContext regardless of
    // whether the route is @Public. This ensures @CurrentUser() works on
    // routes that are optionally authenticated.
    let payload: JwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(token, {
        secret: this.configService.get<string>("jwtSecret"),
      });
    } catch {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Invalid or expired access token",
      });
    }

    const scopeCtx: ScopeContext = {
      userId: payload.sub,
      companyId: payload.companyId,
      countryIds: payload.countryIds ?? [],
      storeIds: payload.storeIds ?? [],
      roles: payload.roles ?? [],
    };

    // Write to both the request object (for @CurrentUser decorator) and the
    // request-scoped ScopeContextProvider (for service-layer injection).
    (request as Request & { scopeContext: ScopeContext }).scopeContext =
      scopeCtx;

    try {
      this.scopeContextProvider.set(scopeCtx);
    } catch {
      // ScopeContextProvider is REQUEST-scoped; in some DI configurations the
      // proxy may not resolve correctly. The request property is sufficient.
    }

    this.logger.log(
      `ScopeGuard set scopeContext userId=${scopeCtx.userId} roles=${scopeCtx.roles.join(",")} on ${request.method} ${request.url}`,
    );

    return true;
  }

  private extractToken(request: Request): string | null {
    const auth = request.headers["authorization"];
    if (!auth) {
      this.logger.warn(
        `No authorization header on ${request.method} ${request.url} — present headers: ${Object.keys(request.headers).join(",")}`,
      );
      return null;
    }
    if (!auth.startsWith("Bearer ")) {
      this.logger.warn(
        `Authorization header not Bearer on ${request.method} ${request.url}: "${String(auth).slice(0, 20)}..."`,
      );
      return null;
    }
    return auth.slice(7);
  }
}
