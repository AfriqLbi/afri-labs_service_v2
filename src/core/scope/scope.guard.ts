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

// Suppress unused-import warning — ForbiddenException used for type-safety in future extensions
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
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const token = this.extractToken(request);

    if (!token) {
      throw new UnauthorizedException({
        code: ErrorCode.UNAUTHORIZED,
        message: "Missing or invalid Authorization header",
      });
    }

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

    this.scopeContextProvider.set(scopeCtx);
    // Attach to request for controllers that use @CurrentUser()
    (request as Request & { scopeContext: ScopeContext }).scopeContext =
      scopeCtx;

    this.logger.debug(
      `ScopeGuard set scopeContext userId=${scopeCtx.userId} on ${request.method} ${request.url}`,
    );

    return true;
  }

  private extractToken(request: Request): string | null {
    const auth = request.headers["authorization"];
    if (!auth || !auth.startsWith("Bearer ")) return null;
    return auth.slice(7);
  }
}
