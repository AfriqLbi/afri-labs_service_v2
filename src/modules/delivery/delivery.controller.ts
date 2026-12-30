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
} from "@nestjs/common";

import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Public } from "../../shared/decorators/public.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { CalculateFeeDto } from "./dto/calculate-fee.dto";
import { CreateDeliveryMethodDto } from "./dto/create-delivery-method.dto";
import { CreateDeliveryZoneDto } from "./dto/create-delivery-zone.dto";
import { UpdateDeliveryMethodDto } from "./dto/update-delivery-method.dto";
import { UpdateDeliveryZoneDto } from "./dto/update-delivery-zone.dto";
import { DeliveryService } from "./delivery.service";

/**
 * DeliveryController
 *
 * Exposes the delivery-method and zone management API under
 * `POST /api/v1/delivery-methods`.
 *
 * Route table (design.md § DeliveryModule API Routes):
 *
 * | Method | Path                                        | Auth                               |
 * |--------|---------------------------------------------|------------------------------------|
 * | POST   | /delivery-methods                           | super_admin / country_manager      |
 * | GET    | /delivery-methods                           | store_staff+ (any authenticated)   |
 * | PATCH  | /delivery-methods/:id                       | super_admin / country_manager      |
 * | POST   | /delivery-methods/:id/zones                 | super_admin / country_manager      |
 * | PATCH  | /delivery-methods/:id/zones/:zoneId         | super_admin / country_manager      |
 * | POST   | /delivery-methods/:id/calculate-fee         | Public                             |
 * | DELETE | /delivery-methods/:id                       | HTTP 405 (always)                  |
 *
 * Requirements: 6.1, 6.2, 6.3, 6.6, 6.7
 */
@Controller("delivery-methods")
export class DeliveryController {
  constructor(private readonly deliveryService: DeliveryService) {}

  // ─── Create delivery method ────────────────────────────────────────────────

  /**
   * POST /api/v1/delivery-methods
   *
   * Creates a new DeliveryMethod. `country_manager` callers must have the
   * `dto.countryId` in their scope (enforced by the service).
   *
   * Requirements: 6.1, 6.6
   */
  @Post()
  @Roles("super_admin", "country_manager")
  createMethod(
    @Body() dto: CreateDeliveryMethodDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.deliveryService.createMethod(dto, ctx);
  }

  // ─── List delivery methods ────────────────────────────────────────────────

  /**
   * GET /api/v1/delivery-methods?countryId=:countryId
   *
   * Returns all DeliveryMethods for the given country. Any authenticated user
   * with at least `store_staff` access may call this endpoint.
   *
   * Requirements: 6.1
   */
  /**
   * GET /api/v1/delivery-methods?countryId=
   *
   * Public: the storefront checkout reads the available delivery methods
   * before any customer session exists. Country-scoped staff reads use the
   * same route with their bearer token.
   *
   * Requirements: 6.1
   */
  @Public()
  @Get()
  listMethods(@Query("countryId") countryId: string) {
    return this.deliveryService.findMethods(countryId);
  }

  // ─── Update delivery method ───────────────────────────────────────────────

  /**
   * PATCH /api/v1/delivery-methods/:id
   *
   * Partially updates a DeliveryMethod. `country_manager` callers must have
   * the method's `countryId` in their scope (enforced by the service).
   *
   * Requirements: 6.1, 6.6
   */
  @Patch(":id")
  @Roles("super_admin", "country_manager")
  updateMethod(
    @Param("id") id: string,
    @Body() dto: UpdateDeliveryMethodDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.deliveryService.updateMethod(id, dto, ctx);
  }

  // ─── Add zone to delivery method ─────────────────────────────────────────

  /**
   * POST /api/v1/delivery-methods/:id/zones
   *
   * Creates a new DeliveryZone linked to the specified DeliveryMethod. The
   * controller injects the route `:id` as `deliveryMethodId` on the DTO so
   * the caller does not need to repeat it in the request body.
   *
   * Requirements: 6.2, 6.6
   */
  @Post(":id/zones")
  @Roles("super_admin", "country_manager")
  createZone(
    @Param("id") id: string,
    @Body() dto: CreateDeliveryZoneDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    dto.deliveryMethodId = id;
    return this.deliveryService.createZone(dto, ctx);
  }

  // ─── Update zone ──────────────────────────────────────────────────────────

  /**
   * PATCH /api/v1/delivery-methods/:id/zones/:zoneId
   *
   * Partially updates a DeliveryZone. `country_manager` callers must have
   * the zone's parent method `countryId` in their scope (enforced by the
   * service).
   *
   * Requirements: 6.2, 6.6
   */
  @Patch(":id/zones/:zoneId")
  @Roles("super_admin", "country_manager")
  updateZone(
    @Param("zoneId") zoneId: string,
    @Body() dto: UpdateDeliveryZoneDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.deliveryService.updateZone(zoneId, dto, ctx);
  }

  // ─── Calculate fee (public) ───────────────────────────────────────────────

  /**
   * POST /api/v1/delivery-methods/:id/calculate-fee
   *
   * Public endpoint — no JWT required — so storefronts can preview shipping
   * costs before checkout.
   *
   * The route `:id` is the delivery method ObjectId. The controller injects it
   * into the DTO before delegating to the service so the body alone is
   * sufficient from the caller's perspective.
   *
   * Requirements: 6.3, 6.4, 6.5
   */
  @Public()
  @Post(":id/calculate-fee")
  calculateFee(@Param("id") id: string, @Body() dto: CalculateFeeDto) {
    return this.deliveryService
      .calculateFee(
        id,
        dto.deliveryAddress,
        dto.weightGrams,
        dto.orderValueMinorUnits,
      )
      .then((feeMinorUnits) => ({ feeMinorUnits }));
  }

  // ─── Delete (HTTP 405) ────────────────────────────────────────────────────

  /**
   * DELETE /api/v1/delivery-methods/:id
   *
   * Delivery methods cannot be deleted (design.md Requirement 6.7).
   * Always returns HTTP 405 Method Not Allowed.
   */
  @Delete(":id")
  deleteMethod(): never {
    throw new MethodNotAllowedException("Delivery methods cannot be deleted");
  }
}
