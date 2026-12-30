import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleInit,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Request } from "express";
import { ROLES_KEY } from "../../../shared/decorators/roles.decorator";
import {
  UserRole,
  ScopeContext,
} from "../../../shared/types/scope-context.types";
import { ErrorCode } from "../../../shared/types/error-codes";

/**
 * RolesGuard enforces the @Roles() decorator.
 *
 * It reads the caller's ScopeContext (populated by ScopeGuard) and checks
 * that the caller holds at least one of the required roles.
 *
 * Super admins always pass the roles check.
 * Routes without @Roles() metadata are not restricted by this guard.
 */
@Injectable()
export class RolesGuard implements CanActivate, OnModuleInit {
  private readonly logger = new Logger(RolesGuard.name);

  constructor(private readonly reflector: Reflector) {}

  onModuleInit() {
    if (!this.reflector) {
      this.logger.error("REFLECTOR IS UNDEFINED — DI failed for RolesGuard");
    } else {
      this.logger.log("RolesGuard initialized — reflector OK");
    }
  }

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    // No @Roles() decorator — route is accessible to any authenticated caller
    if (!requiredRoles || requiredRoles.length === 0) return true;

    const request = context.switchToHttp().getRequest<
      Request & {
        scopeContext?: ScopeContext;
        user?: { sub: string; roles?: string[] };
      }
    >();

    // Prefer ScopeGuard's context; fall back to the Passport JWT payload
    // attached by JwtAuthGuard so role checks work regardless of which guard
    // populated the request first.
    const ctx =
      request.scopeContext ??
      (request.user
        ? {
            userId: request.user.sub,
            companyId: "",
            countryIds: [],
            storeIds: [],
            roles: (request.user.roles ?? []) as UserRole[],
          }
        : undefined);

    // ScopeGuard should have populated scopeContext already
    if (!ctx) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: "No authentication context found",
      });
    }

    // super_admin bypasses all role restrictions
    if (ctx.roles.includes("super_admin")) return true;

    const hasRole = requiredRoles.some((role) => ctx.roles.includes(role));
    if (!hasRole) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: `Requires one of roles: ${requiredRoles.join(", ")}`,
      });
    }

    return true;
  }
}
