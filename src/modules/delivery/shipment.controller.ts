import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  MethodNotAllowedException,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";

import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext, UserRole } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";
import { ShipmentService } from "./shipment.service";
import { CreateShipmentDto } from "./dto/create-shipment.dto";
import { UpdateShipmentStatusDto } from "./dto/update-shipment-status.dto";
import { AddTrackingEventDto } from "./dto/add-tracking-event.dto";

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
 * ShipmentController
 *
 * Route table (design.md § DeliveryModule shipments):
 *
 * | Method | Path                          | Role            |
 * |--------|-------------------------------|-----------------|
 * | POST   | /shipments                    | store_staff+    |
 * | GET    | /shipments/:id                | owner / store_staff+ |
 * | PATCH  | /shipments/:id/status         | store_staff+    |
 * | POST   | /shipments/:id/events         | store_staff+    |
 * | DELETE | /shipments/:id                | HTTP 405 (always) |
 *
 * Requirements: 7.1, 7.2, 7.3, 7.4, 7.5
 */
@Controller("shipments")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class ShipmentController {
  constructor(private readonly shipmentService: ShipmentService) {}

  /**
   * POST /api/v1/shipments — create a shipment for a packed Order and
   * transition the Order to `shipped` (Requirements 7.1, 7.2).
   */
  @Roles(...STAFF_ROLES)
  @Post()
  createShipment(
    @Body() dto: CreateShipmentDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    void ctx;
    return this.shipmentService.createShipment(dto);
  }

  /**
   * GET /api/v1/shipments/:id — single shipment (Requirement 7.1).
   *
   * Staff may read only shipments within their store scope.
   */
  @Roles(...STAFF_ROLES)
  @Get(":id")
  async getShipment(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    const shipment = await this.shipmentService.findById(id);

    if (!ctx.roles.includes("super_admin")) {
      const shipmentStoreId = String(shipment.storeId);
      if (!ctx.storeIds.includes(shipmentStoreId)) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: `Shipment belongs to store ${shipmentStoreId}, which is outside your scope`,
        });
      }
    }

    return shipment;
  }

  /**
   * PATCH /api/v1/shipments/:id/status — update the shipment status and
   * append the status-change event to `events[]` (Requirement 7.3).
   */
  @Roles(...STAFF_ROLES)
  @Patch(":id/status")
  updateStatus(
    @Param("id") id: string,
    @Body() dto: UpdateShipmentStatusDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    void ctx;
    return this.shipmentService.updateStatus(id, dto);
  }

  /**
   * POST /api/v1/shipments/:id/events — append a tracking event to the
   * shipment's append-only `events[]` array (Requirement 7.4 / Property 7).
   */
  @Roles(...STAFF_ROLES)
  @Post(":id/events")
  addTrackingEvent(
    @Param("id") id: string,
    @Body() dto: AddTrackingEventDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    void ctx;
    return this.shipmentService.addTrackingEvent(id, dto);
  }

  /**
   * DELETE /api/v1/shipments/:id — always HTTP 405 (Requirement 7.5).
   */
  @Delete(":id")
  deleteShipment(): never {
    throw new MethodNotAllowedException("Shipments cannot be deleted");
  }
}
