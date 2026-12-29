import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { Request } from "express";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiQuery,
} from "@nestjs/swagger";

import { OrdersService, CreateOrderResult } from "./orders.service";
import { CreateOrderDto } from "./dto/create-order.dto";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Public } from "../../shared/decorators/public.decorator";
import { Roles } from "../../shared/decorators/roles.decorator";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { RolesGuard } from "../auth/guards/roles.guard";
import { GuestUser } from "../auth/guards/guest-jwt.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import {
  OptionalOrderAuthGuard,
  OrderReadAccessGuard,
  OrderWriteAccessGuard,
} from "./guards/orders-access.guard";
import { PaymentRouter } from "../payments/payment-router.service";

type OrderRouteRequest = Request & {
  guestUser?: GuestUser;
  scopeContext?: ScopeContext;
};

/**
 * Serialise an Order document for an HTTP response.
 *
 * Strips the persisted bcrypt guest-token hash — the raw guest token is only
 * ever exposed once, in the create-order response (Requirement 13.1).
 */
function toPlainOrder(order: unknown): Record<string, unknown> {
  const doc = order as { toObject?: () => Record<string, unknown> };
  const obj =
    typeof doc?.toObject === "function"
      ? doc.toObject()
      : ({ ...(order as Record<string, unknown>) } as Record<string, unknown>);
  delete obj["guestTokenHash"];
  return obj;
}

/**
 * OrdersController — order surface with per-route access semantics
 * (Task 21.4).
 *
 * Routes:
 *   POST  /api/v1/orders            — create order (guest checkout allowed)
 *   GET   /api/v1/orders/:id        — tracking/detail read
 *   PATCH /api/v1/orders/:id/cancel — cancel a pending_payment order
 *
 * Guard wiring: there is no global APP_GUARD registration in this codebase,
 * so the controller applies the standard JwtAuthGuard → ScopeGuard →
 * RolesGuard chain itself. Guest-reachable routes additionally declare
 * @Public() so the JWT/scope guards skip them, then rely on the dedicated
 * order access guards (orders-access.guard.ts) which accept either an
 * access JWT or — for reads only — a guest tracking JWT.
 *
 * Access rules (Requirements 24.4, 26.1, 13.3, 13.4):
 *   - customers may only read/cancel orders whose customerId matches the
 *     JWT subject (isolation enforced in OrdersService)
 *   - staff (any non-customer role) are filtered to their storeIds scope;
 *     super_admin bypasses scope checks
 *   - guest JWTs grant read-only access to the single associated order and
 *     are rejected with HTTP 403 on any mutating route
 */
@ApiTags("Orders")
@Controller("orders")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly paymentRouter: PaymentRouter,
  ) {}

  /**
   * GET /api/v1/orders — list orders for the authenticated caller.
   *
   * Customers see only their own orders.
   * Staff see orders scoped to their store(s).
   * super_admin can filter by storeId / countryId / status.
   */
  @Get()
  @ApiBearerAuth("access-token")
  @ApiOperation({
    summary: "List orders (customer sees own; staff sees store-scoped)",
  })
  @ApiOkResponse({ description: "Paginated order list" })
  @ApiQuery({ name: "storeId", required: false })
  @ApiQuery({ name: "countryId", required: false })
  @ApiQuery({ name: "status", required: false })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "skip", required: false, type: Number })
  async listOrders(
    @CurrentUser() ctx: ScopeContext,
    @Query("storeId") storeId?: string,
    @Query("countryId") countryId?: string,
    @Query("status") status?: string,
    @Query("limit") limit?: string,
    @Query("skip") skip?: string,
  ): Promise<Record<string, unknown>[]> {
    const orders = await this.ordersService.listOrdersForCaller(ctx, {
      storeId,
      countryId,
      status,
      limit: limit ? Math.min(parseInt(limit, 10), 100) : 20,
      skip: skip ? Math.max(parseInt(skip, 10), 0) : 0,
    });
    return orders.map((o) => toPlainOrder(o));
  }

  /**
   * POST /api/v1/orders — create an order snapshot (Requirement 24.4).
   *
   * Public so anonymous guest checkout works. Authenticated customers have
   * their customerId forced onto the order from the JWT subject (client-
   * supplied customerId values are ignored for customer-role callers to
   * prevent spoofing another user's order linkage).
   */
  @Post()
  @Public()
  @UseGuards(OptionalOrderAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "Create an order (guest checkout supported)" })
  @ApiCreatedResponse({ description: "Order created" })
  async createOrder(
    @Body() dto: CreateOrderDto,
    @CurrentUser() ctx: ScopeContext | null,
  ): Promise<Record<string, unknown>> {
    if (ctx && ctx.roles.includes("customer")) {
      dto.customerId = ctx.userId;
    }

    // Guest orders must carry a contact address (Requirement 24.4).
    if (!dto.customerId && !dto.guestEmail) {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_ERROR,
        message: "guestEmail is required for guest orders",
        details: [
          {
            field: "guestEmail",
            message: "required when the order is not linked to a customerId",
          },
        ],
      });
    }

    const result: CreateOrderResult = await this.ordersService.createOrder(dto);

    const body: Record<string, unknown> = {
      ...toPlainOrder(result.order),
    };
    // Raw guest token + signed tracking JWT are exposed exactly once, here.
    if (result.guestToken) {
      body["guestToken"] = result.guestToken;
    }
    if (result.guestJwt) {
      body["guestJwt"] = result.guestJwt;
    }
    return body;
  }

  /**
   * GET /api/v1/orders/:id — order detail / guest tracking.
   *
   * Public + OrderReadAccessGuard: the guard accepts either an access JWT
   * (attaching scopeContext) or a guest JWT (attaching guestUser scoped to
   * a single orderId, GET-only).
   */
  @Get(":id")
  @Public()
  @UseGuards(OrderReadAccessGuard)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Get order by ID (guest JWT or access JWT)" })
  async getOrder(
    @Param("id") id: string,
    @Req() request: OrderRouteRequest,
  ): Promise<Record<string, unknown>> {
    if (request.guestUser) {
      // Guest JWTs are scoped to exactly one order (Requirement 13.3).
      if (request.guestUser.orderId !== id) {
        throw new ForbiddenException({
          code: ErrorCode.FORBIDDEN,
          message: "Guest token is scoped to a different order",
        });
      }
      const order = await this.ordersService.findOrderForGuest(
        id,
        request.guestUser.guestToken,
      );
      return toPlainOrder(order);
    }

    const order = await this.ordersService.findOrderForCaller(
      id,
      request.scopeContext ?? null,
    );
    return toPlainOrder(order);
  }

  /**
   * PATCH /api/v1/orders/:id/cancel — cancel a pending_payment order
   * (Requirements 26.1–26.3).
   *
   * Mutating route: the write guard rejects guest JWTs with HTTP 403 and
   * requires an access JWT. Ownership / store-scope checks run in
   * OrdersService.cancelOrderForCaller() before the state-machine
   * transition is applied.
   */
  @Patch(":id/cancel")
  @UseGuards(OrderWriteAccessGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth("access-token")
  @ApiOperation({ summary: "Cancel a pending_payment order" })
  async cancelOrder(
    @Param("id") id: string,
    @CurrentUser() ctx: ScopeContext,
  ): Promise<Record<string, unknown>> {
    const order = await this.ordersService.cancelOrderForCaller(id, ctx);
    return toPlainOrder(order);
  }

  // ─── V1 compatibility routes ───────────────────────────────────────────────

  /**
   * GET /api/v1/orders/reference/:ref — look up an order by orderNumber.
   *
   * Public so the storefront's order-tracking page can display status
   * without authentication.
   */
  @Get("reference/:ref")
  @Public()
  @ApiOperation({ summary: "Get order by order reference number" })
  async getByReference(
    @Param("ref") ref: string,
  ): Promise<Record<string, unknown>> {
    const order = await this.ordersService.findByReference(ref);
    return toPlainOrder(order);
  }

  /**
   * POST /api/v1/orders/:id/pay — create a hosted checkout URL for an order.
   *
   * Public (guests with order ID can request a checkout URL). Payment
   * confirmation still happens exclusively via gateway webhooks.
   */
  @Post(":id/pay")
  @Public()
  @UseGuards(OptionalOrderAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "Get a hosted payment URL for an existing order" })
  @ApiCreatedResponse({ description: "Hosted checkout URL" })
  async payOrder(
    @Param("id") id: string,
    @Body() body: { provider?: string },
  ): Promise<Record<string, unknown>> {
    const result = await this.paymentRouter.initializeForOrder(
      id,
      body.provider as "paystack" | "flutterwave" | "stripe" | undefined,
    );
    return result as Record<string, unknown>;
  }
}

/** Admin-only order management (fulfil / cancel / production-stage). */
@ApiTags("Admin — Orders")
@ApiBearerAuth("access-token")
@Controller("admin/orders")
@UseGuards(JwtAuthGuard, ScopeGuard, RolesGuard)
export class AdminOrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Patch(":id/fulfil")
  @Roles("super_admin", "country_manager", "store_manager")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Mark an order as delivered (admin fulfil)" })
  async fulfil(
    @Param("id") id: string,
    @CurrentUser() ctx: ScopeContext,
  ): Promise<Record<string, unknown>> {
    const order = await this.ordersService.transitionOrderForAdmin(
      id,
      "delivered",
      ctx,
    );
    return order.toObject
      ? order.toObject()
      : (order as unknown as Record<string, unknown>);
  }

  @Patch(":id/cancel")
  @Roles("super_admin", "country_manager", "store_manager")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Admin cancel an order" })
  async cancel(
    @Param("id") id: string,
    @CurrentUser() ctx: ScopeContext,
  ): Promise<Record<string, unknown>> {
    const order = await this.ordersService.transitionOrderForAdmin(
      id,
      "cancelled",
      ctx,
    );
    return order.toObject
      ? order.toObject()
      : (order as unknown as Record<string, unknown>);
  }

  @Patch(":id/production-stage")
  @Roles(
    "super_admin",
    "country_manager",
    "store_manager",
    "tailor",
    "store_staff",
  )
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Advance order to in_production stage" })
  async toProduction(
    @Param("id") id: string,
    @CurrentUser() ctx: ScopeContext,
  ): Promise<Record<string, unknown>> {
    const order = await this.ordersService.transitionOrderForAdmin(
      id,
      "in_production",
      ctx,
    );
    return order.toObject
      ? order.toObject()
      : (order as unknown as Record<string, unknown>);
  }
}
