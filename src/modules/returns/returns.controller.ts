import {
  Body,
  Controller,
  Delete,
  Get,
  MethodNotAllowedException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";

import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext, UserRole } from "../../shared/types/scope-context.types";
import { ReturnsService } from "./returns.service";
import { CreateReturnDto } from "./dto/create-return.dto";
import { InspectReturnDto } from "./dto/inspect-return.dto";
import { ResolveReturnDto } from "./dto/resolve-return.dto";

/** Every staff role at or above `store_staff` (design.md route table). */
const STAFF_ROLES: UserRole[] = [
  "super_admin",
  "country_manager",
  "store_manager",
  "store_staff",
  "tailor",
  "finance",
];

/** Every role at or above `store_manager`. */
const MANAGER_ROLES: UserRole[] = [
  "super_admin",
  "country_manager",
  "store_manager",
];

/** Roles permitted to submit and read their own returns (customers included). */
const SUBMIT_ROLES: UserRole[] = [...STAFF_ROLES, "customer"];

/**
 * ReturnsController
 *
 * Route table (design.md § ReturnsModule):
 *
 * | Method | Path                          | Role                       |
 * |--------|-------------------------------|----------------------------|
 * | POST   | /returns                      | customer / store_staff+    |
 * | GET    | /returns                      | store_staff+                |
 * | GET    | /returns/:id                  | owner / store_staff+       |
 * | PATCH  | /returns/:id/approve          | store_manager+              |
 * | PATCH  | /returns/:id/receive          | store_staff+                |
 * | PATCH  | /returns/:id/inspect          | store_staff+                |
 * | PATCH  | /returns/:id/resolve          | store_manager+              |
 * | DELETE | /returns/:id                  | HTTP 405 (always)           |
 *
 * Requirements: 9.1, 9.3, 9.4, 9.5, 9.8
 */
@Controller("returns")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class ReturnsController {
  constructor(private readonly returnsService: ReturnsService) {}

  /**
   * POST /api/v1/returns — submit a return request after eligibility
   * validation (Requirements 9.1, 9.2).
   */
  @Roles(...SUBMIT_ROLES)
  @Post()
  createReturn(
    @Body() dto: CreateReturnDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.returnsService.createReturn(dto, ctx);
  }

  /**
   * GET /api/v1/returns?storeId=&orderId=&status= — scope-filtered listing
   * for staff (Requirement 9.1).
   */
  @Roles(...STAFF_ROLES)
  @Get()
  listReturns(
    @CurrentUser() ctx: ScopeContext,
    @Query("storeId") storeId?: string,
    @Query("orderId") orderId?: string,
    @Query("status") status?: string,
  ) {
    return this.returnsService.findAll(ctx, { storeId, orderId, status });
  }

  /**
   * GET /api/v1/returns/:id — single return; staff within store scope or the
   * owning customer (Requirement 9.1).
   */
  @Roles(...SUBMIT_ROLES)
  @Get(":id")
  getReturn(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.returnsService.findForCaller(id, ctx);
  }

  /**
   * PATCH /api/v1/returns/:id/approve — approve the return
   * (Requirement 9.3).
   */
  @Roles(...MANAGER_ROLES)
  @Patch(":id/approve")
  approveReturn(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.returnsService.approveReturn(id, ctx);
  }

  /**
   * PATCH /api/v1/returns/:id/receive — mark items physically received
   * (Requirement 9.3).
   */
  @Roles(...STAFF_ROLES)
  @Patch(":id/receive")
  receiveItems(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.returnsService.receiveItems(id, ctx);
  }

  /**
   * PATCH /api/v1/returns/:id/inspect — record per-line conditions
   * (Requirement 9.4).
   */
  @Roles(...STAFF_ROLES)
  @Patch(":id/inspect")
  inspectItems(
    @Param("id") id: string,
    @Body() dto: InspectReturnDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.returnsService.inspectItems(id, dto, ctx);
  }

  /**
   * PATCH /api/v1/returns/:id/resolve — resolve the return with stock and
   * refund side effects (Requirements 9.5–9.7).
   */
  @Roles(...MANAGER_ROLES)
  @Patch(":id/resolve")
  resolveReturn(
    @Param("id") id: string,
    @Body() dto: ResolveReturnDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.returnsService.resolveReturn(id, dto, ctx);
  }

  /**
   * DELETE /api/v1/returns/:id — always HTTP 405 (Requirement 9.8).
   */
  @Delete(":id")
  deleteReturn(): never {
    throw new MethodNotAllowedException("Return requests cannot be deleted");
  }
}
