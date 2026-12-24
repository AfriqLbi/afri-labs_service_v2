import {
  Controller,
  Get,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiQuery,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext, UserRole } from "../../shared/types/scope-context.types";
import { MeasurementProfilesService } from "./measurement-profiles.service";
import { UpsertMeasurementProfileDto } from "./dto/upsert-measurement-profile.dto";

const STAFF_ROLES: UserRole[] = [
  "super_admin",
  "country_manager",
  "store_manager",
  "store_staff",
  "tailor",
  "finance",
];

/**
 * MeasurementProfilesController
 *
 * Storefront-compatible routes (the frontend's `measurements` API object):
 *   GET    /measurements                       — list own profiles
 *   POST   /measurements                       — create/upsert a profile
 *   GET    /measurements/:id                   — (not used by storefront; kept for staff)
 *   PATCH  /measurements/:id                   — update own profile by id
 *   DELETE /measurements/:id                   — delete own profile by id
 *
 * Country-scoped routes (backend-v2 native):
 *   GET  /customers/me/measurements?countryId=&garmentType=
 *   PUT  /customers/me/measurements
 *   GET  /customers/:customerId/measurements?countryId=&garmentType=
 *   GET  /customers/:customerId/measurements/all
 */
@ApiTags("Measurement Profiles")
@Controller()
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class MeasurementProfilesController {
  constructor(private readonly profilesService: MeasurementProfilesService) {}

  // ─── Storefront-compatible routes (/measurements...) ─────────────────────

  /**
   * GET /api/v1/measurements
   * Lists the caller's own profiles across all countries/garment types.
   */
  @Get("measurements")
  @Roles("customer", ...STAFF_ROLES)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "List own measurement profiles" })
  listOwn(@CurrentUser() ctx: ScopeContext) {
    return this.profilesService.listProfilesForCustomer(ctx.userId);
  }

  /**
   * POST /api/v1/measurements
   * Create (or replace) one of the caller's own profiles.
   */
  @Put("measurements")
  @Roles("customer", ...STAFF_ROLES)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Create/upsert own measurement profile" })
  @ApiOkResponse({ description: "Saved profile" })
  createOwn(
    @Body() dto: UpsertMeasurementProfileDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.profilesService.upsertProfile(ctx.userId, dto);
  }

  /**
   * PATCH /api/v1/measurements/:id
   * Update one of the caller's own profiles by document id.
   */
  @Patch("measurements/:id")
  @Roles("customer", ...STAFF_ROLES)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Update own measurement profile by id" })
  async updateOwn(
    @Param("id") id: string,
    @Body() dto: UpsertMeasurementProfileDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    await this.profilesService.deleteProfile(id, ctx.userId);
    return this.profilesService.upsertProfile(ctx.userId, dto);
  }

  /**
   * DELETE /api/v1/measurements/:id
   * Delete one of the caller's own profiles by document id.
   */
  @Delete("measurements/:id")
  @Roles("customer", ...STAFF_ROLES)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Delete own measurement profile by id" })
  removeOwn(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.profilesService.deleteProfile(id, ctx.userId);
  }

  // ─── Country-scoped routes (/customers...) ───────────────────────────────

  /**
   * GET /api/v1/customers/me/measurements?countryId=&garmentType=
   * Own profile for a country (+optional garment type). Null body when absent.
   */
  @Get("customers/me/measurements")
  @Roles("customer", ...STAFF_ROLES)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get own measurement profile for a country" })
  @ApiQuery({ name: "countryId", required: true })
  @ApiQuery({ name: "garmentType", required: false })
  getOwnProfile(
    @CurrentUser() ctx: ScopeContext,
    @Query("countryId") countryId: string,
    @Query("garmentType") garmentType?: string,
  ) {
    return this.profilesService.getProfile(ctx.userId, countryId, garmentType);
  }

  /** GET /api/v1/customers/me/measurements/all — all own profiles. */
  @Get("customers/me/measurements/all")
  @Roles("customer", ...STAFF_ROLES)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "List all own measurement profiles" })
  listOwnProfiles(@CurrentUser() ctx: ScopeContext) {
    return this.profilesService.listProfilesForCustomer(ctx.userId);
  }

  /** PUT /api/v1/customers/me/measurements — upsert own profile. */
  @Put("customers/me/measurements")
  @Roles("customer", ...STAFF_ROLES)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Upsert own measurement profile for a country" })
  upsertOwnProfile(
    @Body() dto: UpsertMeasurementProfileDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.profilesService.upsertProfile(ctx.userId, dto);
  }

  /** GET /api/v1/customers/:customerId/measurements?countryId= — staff read. */
  @Get("customers/:customerId/measurements")
  @Roles(...STAFF_ROLES)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Staff: get a customer's measurement profile" })
  @ApiQuery({ name: "countryId", required: true })
  @ApiQuery({ name: "garmentType", required: false })
  getCustomerProfile(
    @Param("customerId") customerId: string,
    @Query("countryId") countryId: string,
    @Query("garmentType") garmentType?: string,
  ) {
    return this.profilesService.getProfileForCustomer(
      customerId,
      countryId,
      garmentType,
    );
  }

  /** GET /api/v1/customers/:customerId/measurements/all — staff list. */
  @Get("customers/:customerId/measurements/all")
  @Roles(...STAFF_ROLES)
  @ApiBearerAuth("access-token")
  @ApiOperation({
    summary: "Staff: list all measurement profiles for a customer",
  })
  listCustomerProfiles(@Param("customerId") customerId: string) {
    return this.profilesService.listProfilesForCustomer(customerId);
  }
}
