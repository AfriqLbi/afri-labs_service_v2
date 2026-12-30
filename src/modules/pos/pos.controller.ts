import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  MethodNotAllowedException,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";

import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { FeatureFlagGuard } from "../../core/scope/feature-flag.guard";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { RequiresFeature } from "../../shared/decorators/requires-feature.decorator";
import { ScopeContext, UserRole } from "../../shared/types/scope-context.types";
import { PosService } from "./pos.service";
import { CreatePosOrderDto } from "./dto/create-pos-order.dto";

/** Every staff role at or above `store_staff` (design.md route table). */
const STAFF_ROLES: UserRole[] = [
  "super_admin",
  "country_manager",
  "store_manager",
  "store_staff",
  "tailor",
  "finance",
];

/**
 * PosController
 *
 * Route table (design.md § PosModule):
 *
 * | Method | Path                | Role                        |
 * |--------|---------------------|-----------------------------|
 * | POST   | /pos/orders         | store_staff+ (flag-gated)   |
 * | GET    | /pos/orders         | store_staff+                 |
 * | GET    | /pos/orders/:id     | store_staff+                 |
 * | DELETE | /pos/orders/:id     | HTTP 405 (always)            |
 *
 * Guard wiring: JwtAuthGuard → ScopeGuard → RolesGuard → FeatureFlagGuard.
 * The FeatureFlagGuard reads the `@RequiresFeature('posEnabled')` metadata on
 * the create handler and resolves `countryId` from the request body, throwing
 * HTTP 422 FEATURE_DISABLED when the Country's flag is false — before the
 * service-level POS_UNAVAILABLE pre-checks run (Requirement 8.1 / Property 1).
 *
 * Requirements: 8.1, 8.6, 8.7
 */
@Controller("pos")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard, FeatureFlagGuard)
export class PosController {
  constructor(private readonly posService: PosService) {}

  /**
   * POST /api/v1/pos/orders — record a walk-in sale with immediate stock
   * commit (Requirements 8.1–8.5).
   */
  @Roles(...STAFF_ROLES)
  @RequiresFeature("posEnabled")
  @Post("orders")
  @HttpCode(HttpStatus.CREATED)
  createPosOrder(
    @Body() dto: CreatePosOrderDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.posService.createPosOrder(dto, ctx);
  }

  /**
   * GET /api/v1/pos/orders?storeId=&status= — scope-filtered POS order list
   * (Requirement 8.6).
   */
  @Roles(...STAFF_ROLES)
  @Get("orders")
  listPosOrders(
    @CurrentUser() ctx: ScopeContext,
    @Query("storeId") storeId?: string,
    @Query("status") status?: string,
  ) {
    return this.posService.listPosOrders(ctx, { storeId, status });
  }

  /**
   * GET /api/v1/pos/orders/:id — single POS order (Requirement 8.6).
   */
  @Roles(...STAFF_ROLES)
  @Get("orders/:id")
  getPosOrder(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.posService.findPosOrderForCaller(id, ctx);
  }

  /**
   * DELETE /api/v1/pos/orders/:id — always HTTP 405 (Requirement 8.7).
   */
  @Delete("orders/:id")
  deletePosOrder(): never {
    throw new MethodNotAllowedException("POS orders cannot be deleted");
  }
}
