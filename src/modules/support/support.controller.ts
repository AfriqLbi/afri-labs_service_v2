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
import { SupportService } from "./support.service";
import { CreateSupportTicketDto } from "./dto/create-support-ticket.dto";
import { AssignTicketDto } from "./dto/assign-ticket.dto";
import { UpdateTicketStatusDto } from "./dto/update-ticket-status.dto";

/** Roles permitted to list, assign, and update tickets. */
const STAFF_ROLES: UserRole[] = [
  "super_admin",
  "country_manager",
  "store_manager",
  "store_staff",
  "tailor",
  "finance",
];

/** Roles permitted to create tickets and read their own. */
const SUBMIT_ROLES: UserRole[] = [...STAFF_ROLES, "customer"];

/**
 * SupportController
 *
 * Route table (design.md § SupportModule):
 *
 * | Method | Path                          | Role                        |
 * |--------|-------------------------------|-----------------------------|
 * | POST   | /support-tickets              | customer / store_staff+     |
 * | GET    | /support-tickets              | store_staff+                 |
 * | GET    | /support-tickets/:id           | owner / store_staff+        |
 * | PATCH  | /support-tickets/:id           | store_staff+                 |
 * | PATCH  | /support-tickets/:id/assign     | store_staff+                 |
 * | DELETE | /support-tickets/:id           | HTTP 405 (always)            |
 *
 * Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7
 */
@Controller("support-tickets")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class SupportController {
  constructor(private readonly supportService: SupportService) {}

  /**
   * POST /api/v1/support-tickets — create a ticket (Requirement 11.2).
   *
   * Customer-role callers have `customerId` forced from the JWT subject so a
   * caller cannot file a ticket against another user.
   */
  @Roles(...SUBMIT_ROLES)
  @Post()
  createTicket(
    @Body() dto: CreateSupportTicketDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    if (ctx.roles.includes("customer")) {
      dto.customerId = ctx.userId;
    }
    return this.supportService.createTicket(dto, ctx);
  }

  /**
   * GET /api/v1/support-tickets?storeId=&status=&orderId= — staff listing;
   * customers receive only their own tickets (Requirement 11.6).
   */
  @Roles(...SUBMIT_ROLES)
  @Get()
  listTickets(
    @CurrentUser() ctx: ScopeContext,
    @Query("storeId") storeId?: string,
    @Query("status") status?: string,
    @Query("orderId") orderId?: string,
  ) {
    return this.supportService.findAll(ctx, { storeId, status, orderId });
  }

  /**
   * GET /api/v1/support-tickets/:id — owner or in-scope staff
   * (Requirement 11.6).
   */
  @Roles(...SUBMIT_ROLES)
  @Get(":id")
  getTicket(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.supportService.findForCaller(id, ctx);
  }

  /**
   * PATCH /api/v1/support-tickets/:id — status transition with
   * resolvedAt / closedAt stamping and closed-state finality
   * (Requirements 11.4, 11.5).
   */
  @Roles(...STAFF_ROLES)
  @Patch(":id")
  updateStatus(
    @Param("id") id: string,
    @Body() dto: UpdateTicketStatusDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.supportService.updateStatus(id, dto.status, ctx);
  }

  /**
   * PATCH /api/v1/support-tickets/:id/assign — assign a staff member and
   * transition an open ticket to in_progress (Requirement 11.3).
   */
  @Roles(...STAFF_ROLES)
  @Patch(":id/assign")
  assignTicket(
    @Param("id") id: string,
    @Body() dto: AssignTicketDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.supportService.assignTicket(id, dto.staffId, ctx);
  }

  /**
   * DELETE /api/v1/support-tickets/:id — always HTTP 405 (Requirement 11.7).
   */
  @Delete(":id")
  deleteTicket(): never {
    throw new MethodNotAllowedException("Support tickets cannot be deleted");
  }
}
