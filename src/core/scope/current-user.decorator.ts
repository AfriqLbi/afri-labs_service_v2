import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import { Request } from "express";
import {
  JwtPayload,
  ScopeContext,
} from "../../shared/types/scope-context.types";

/**
 * Resolves the caller's ScopeContext for the current request.
 *
 * Resolution order:
 *   1. request.scopeContext — set by ScopeGuard when it runs (preferred).
 *   2. request.user — the JWT payload attached by Passport's JwtStrategy when
 *      JwtAuthGuard authenticates the request. Every field ScopeContext needs
 *      lives on the payload (sub, companyId, countryIds, storeIds, roles), so
 *      this is a complete fallback that does not depend on ScopeGuard having
 *      executed. Authenticated-but-public routes and any request where the
 *      guard ordering did not populate scopeContext therefore still resolve.
 *
 * Returns null when neither source exists (unauthenticated request).
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ScopeContext | null => {
    const request = ctx.switchToHttp().getRequest<
      Request & {
        scopeContext?: ScopeContext;
        user?: JwtPayload;
      }
    >();

    if (request.scopeContext) return request.scopeContext;

    const payload = request.user;
    if (payload && typeof payload === "object" && payload.sub) {
      return {
        userId: payload.sub,
        companyId: payload.companyId,
        countryIds: payload.countryIds ?? [],
        storeIds: payload.storeIds ?? [],
        roles: payload.roles ?? [],
      };
    }

    return null;
  },
);
