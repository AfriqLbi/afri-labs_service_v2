import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  MethodNotAllowedException,
  NotFoundException,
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
import { Public } from "../../shared/decorators/public.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ErrorCode } from "../../shared/types/error-codes";
import { CustomRequestDocument } from "./schemas/custom-request.schema";
import { ScopeContext, UserRole } from "../../shared/types/scope-context.types";
import { CustomRequestsService } from "./custom-requests.service";
import { QuotesService } from "./quotes.service";
import { CreateCustomRequestDto } from "./dto/create-custom-request.dto";
import { UpdateCustomRequestDto } from "./dto/update-custom-request.dto";
import { AssignStaffDto } from "./dto/assign-staff.dto";
import { CreateQuoteDto } from "./dto/create-quote.dto";
import { OptionalCustomAuthGuard } from "./guards/optional-auth.guard";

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

/**
 * CustomRequestsController
 *
 * Route table (design.md § CustomRequestsModule):
 *
 * | Method | Path                                          | Role                     |
 * |--------|-----------------------------------------------|--------------------------|
 * | POST   | /custom-requests                              | Public / customer        |
 * | GET    | /custom-requests                              | store_staff+             |
 * | GET    | /custom-requests/:id                          | owner / store_staff+     |
 * | PATCH  | /custom-requests/:id                          | store_staff+             |
 * | PATCH  | /custom-requests/:id/assign                   | store_manager+           |
 * | PATCH  | /custom-requests/:id/cancel                  | store_manager+           |
 * | POST   | /custom-requests/:id/quotes                   | store_manager+           |
 * | GET    | /custom-requests/:id/quotes                   | store_staff+ / owner     |
 * | POST   | /custom-requests/:crId/quotes/:qId/send       | store_manager+           |
 * | POST   | /custom-requests/:crId/quotes/:qId/accept     | customer / owner         |
 * | POST   | /custom-requests/:crId/quotes/:qId/reject     | customer / owner         |
 * | DELETE | /custom-requests (and every sub-path)        | HTTP 405                 |
 *
 * Guard wiring: there is no global APP_GUARD registration in this codebase,
 * so the controller applies the standard JwtAuthGuard → ScopeGuard →
 * RolesGuard chain itself (same convention as OrdersController).
 *
 * Requirements: 3.1, 3.5, 4.4, 4.7
 */
@Controller("custom-requests")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class CustomRequestsController {
  constructor(
    private readonly customRequestsService: CustomRequestsService,
    private readonly quotesService: QuotesService,
  ) {}

  // ─── Submit (Public / customer) ─────────────────────────────────────────────

  /**
   * POST /api/v1/custom-requests
   *
   * Reachable anonymously (guest submission via guestEmail) and by
   * authenticated customers. Authenticated customers have their customerId
   * forced from the JWT subject so a caller cannot link a request to
   * another user (Requirement 3.1).
   */
  @Public()
  @UseGuards(OptionalCustomAuthGuard)
  @Post()
  async submitRequest(
    @Body() dto: CreateCustomRequestDto,
    @CurrentUser() ctx: ScopeContext | null,
  ) {
    if (ctx && ctx.roles.includes("customer")) {
      dto.customerId = ctx.userId;
    }

    // Guest submissions must carry a contact email so quotes can be sent
    // back (Requirement 3.1, 12.2).
    if (!dto.customerId && !dto.guestEmail) {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_ERROR,
        message: "guestEmail is required for guest custom requests",
        details: [
          {
            field: "guestEmail",
            message: "required when the request is not linked to a customerId",
          },
        ],
      });
    }

    return this.customRequestsService.submitRequest(dto);
  }

  // ─── List (store_staff+) ────────────────────────────────────────────────────

  /**
   * GET /api/v1/custom-requests?storeId=&countryId=&status=
   *
   * Scope-filtered listing for staff (Requirement 3.1).
   */
  @Roles(...STAFF_ROLES)
  @Get()
  listRequests(
    @CurrentUser() ctx: ScopeContext,
    @Query("storeId") storeId?: string,
    @Query("countryId") countryId?: string,
    @Query("status") status?: string,
  ) {
    return this.customRequestsService.findAll(ctx, storeId, countryId, status);
  }

  // ─── Read one (owner / store_staff+) ───────────────────────────────────────

  /**
   * GET /api/v1/custom-requests/:id
   *
   * Staff may read any request inside their store scope; customers may
   * only read their own requests (Requirement 3.1).
   */
  @Get(":id")
  async getRequest(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    const doc = await this.customRequestsService.findById(id);
    this.assertCanRead(doc, ctx);
    return doc;
  }

  // ─── Update (store_staff+) ──────────────────────────────────────────────────

  /**
   * PATCH /api/v1/custom-requests/:id
   *
   * Partial update; the service enforces price/measurements lock rules
   * (Requirement 4.6) and store scope.
   */
  @Roles(...STAFF_ROLES)
  @Patch(":id")
  updateRequest(
    @Param("id") id: string,
    @Body() dto: UpdateCustomRequestDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.customRequestsService.updateRequest(id, dto, ctx);
  }

  /**
   * PATCH /api/v1/custom-requests/:id/assign
   *
   * Assigns a staff member and transitions the request to under_review
   * (Requirement 3.4). store_manager or higher.
   */
  @Roles(...MANAGER_ROLES)
  @Patch(":id/assign")
  assignStaff(
    @Param("id") id: string,
    @Body() dto: AssignStaffDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.customRequestsService.assignStaff(id, dto.staffId, ctx);
  }

  /**
   * PATCH /api/v1/custom-requests/:id/cancel
   *
   * Staff cancellation before the request enters production.
   * store_manager or higher.
   */
  @Roles(...MANAGER_ROLES)
  @Patch(":id/cancel")
  cancelRequest(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    return this.customRequestsService.cancelRequest(id, ctx);
  }

  // ─── Quotes ────────────────────────────────────────────────────────────────

  /**
   * POST /api/v1/custom-requests/:id/quotes
   *
   * Creates a new draft quote version (Requirement 4.1).
   * store_manager or higher. The route param is authoritative for the
   * parent CustomRequest; storeId/countryId default to the parent
   * request's values when the caller omits them.
   */
  @Roles(...MANAGER_ROLES)
  @Post(":id/quotes")
  async createQuote(
    @Param("id") id: string,
    @Body() dto: CreateQuoteDto,
    @CurrentUser() ctx: ScopeContext,
  ) {
    const parent = await this.customRequestsService.findById(id);

    dto.customRequestId = id;
    dto.storeId = dto.storeId ?? String(parent.storeId);
    dto.countryId = dto.countryId ?? String(parent.countryId);

    return this.quotesService.createQuote(dto, ctx.userId);
  }

  /**
   * GET /api/v1/custom-requests/:id/quotes
   *
   * Lists every quote version for the parent request in ascending version
   * order (Requirement 4.7). Staff read within store scope; customers read
   * only their own requests' quotes.
   */
  @Get(":id/quotes")
  async listQuotes(@Param("id") id: string, @CurrentUser() ctx: ScopeContext) {
    const parent = await this.customRequestsService.findById(id);
    this.assertCanRead(parent, ctx);
    return this.quotesService.findAllForRequest(id);
  }

  /**
   * POST /api/v1/custom-requests/:crId/quotes/:qId/send
   *
   * Sends the quote to the customer (Requirements 4.2, 4.3).
   * store_manager or higher.
   */
  @Roles(...MANAGER_ROLES)
  @Post(":crId/quotes/:qId/send")
  async sendQuote(@Param("crId") crId: string, @Param("qId") qId: string) {
    await this.assertQuoteBelongsToRequest(qId, crId);
    return this.quotesService.sendQuote(qId);
  }

  /**
   * POST /api/v1/custom-requests/:crId/quotes/:qId/accept
   *
   * Accepts a sent quote: creates the Order, initiates payment and returns
   * `{ orderId, paymentUrl }` (Requirement 4.4). Reachable by the owning
   * customer (or guest with the link) and by staff acting on their behalf.
   */
  @Post(":crId/quotes/:qId/accept")
  async acceptQuote(
    @Param("crId") crId: string,
    @Param("qId") qId: string,
    @CurrentUser() ctx: ScopeContext,
  ) {
    const parent = await this.assertQuoteBelongsToRequest(qId, crId);
    this.assertCanRead(parent, ctx);
    return this.quotesService.acceptQuote(qId);
  }

  /**
   * POST /api/v1/custom-requests/:crId/quotes/:qId/reject
   *
   * Rejects a sent quote and returns the parent request to under_review.
   * Reachable by the owning customer and by staff.
   */
  @Post(":crId/quotes/:qId/reject")
  async rejectQuote(
    @Param("crId") crId: string,
    @Param("qId") qId: string,
    @CurrentUser() ctx: ScopeContext,
  ) {
    const parent = await this.assertQuoteBelongsToRequest(qId, crId);
    this.assertCanRead(parent, ctx);
    return this.quotesService.rejectQuote(qId);
  }

  // ─── Delete (HTTP 405) ─────────────────────────────────────────────────────

  /**
   * DELETE /api/v1/custom-requests — always HTTP 405 (Requirements 3.5, 4.7).
   */
  @Delete()
  deleteCollection(): never {
    throw new MethodNotAllowedException("Custom requests cannot be deleted");
  }

  /**
   * DELETE /api/v1/custom-requests/:id — always HTTP 405 (Requirement 3.5).
   */
  @Delete(":id")
  deleteRequest(): never {
    throw new MethodNotAllowedException("Custom requests cannot be deleted");
  }

  /**
   * DELETE /api/v1/custom-requests/:id/quotes — always HTTP 405 (Req 4.7).
   */
  @Delete(":id/quotes")
  deleteQuotes(): never {
    throw new MethodNotAllowedException("Quotes cannot be deleted");
  }

  /**
   * DELETE /api/v1/custom-requests/:crId/quotes/:qId — always HTTP 405
   * (Requirement 4.7).
   */
  @Delete(":crId/quotes/:qId")
  deleteQuote(): never {
    throw new MethodNotAllowedException("Quotes cannot be deleted");
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Verify that the quote identified by `qId` belongs to the CustomRequest
   * identified by `crId`; throws 404 otherwise (no existence leak).
   * Returns the loaded parent CustomRequest for follow-up access checks.
   */
  private async assertQuoteBelongsToRequest(
    qId: string,
    crId: string,
  ): Promise<CustomRequestDocument> {
    const quote = await this.quotesService.findById(qId);

    if (String(quote.customRequestId) !== crId) {
      // Quote exists but is not a quote of this custom request.
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: `Quote ${qId} not found for custom request ${crId}`,
      });
    }

    return this.customRequestsService.findById(crId);
  }

  /**
   * Read access: super_admin bypasses; staff must be inside the request's
   * store scope; customer-role callers must own the request (Req 3.1).
   */
  private assertCanRead(doc: CustomRequestDocument, ctx: ScopeContext): void {
    if (ctx.roles.includes("super_admin")) return;

    const docStoreId = String(doc.storeId);
    const docCustomerId = doc.customerId ? String(doc.customerId) : null;

    const isStaff = ctx.roles.some((r) => r !== "customer");
    if (isStaff) {
      if (!ctx.storeIds.includes(docStoreId)) {
        throw new ForbiddenException({
          code: ErrorCode.SCOPE_VIOLATION,
          message: `CustomRequest belongs to store ${docStoreId}, which is outside your scope`,
        });
      }
      return;
    }

    if (!docCustomerId || docCustomerId !== ctx.userId) {
      throw new ForbiddenException({
        code: ErrorCode.SCOPE_VIOLATION,
        message: "Customers may only access their own custom requests",
      });
    }
  }
}
