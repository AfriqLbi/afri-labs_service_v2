import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiQuery,
} from "@nestjs/swagger";
import { CartService } from "./cart.service";
import { AddToCartDto } from "./dto/add-to-cart.dto";
import { CartCheckoutDto } from "./dto/cart-checkout.dto";
import { CurrentUser } from "../../core/scope/current-user.decorator";
import { Public } from "../../shared/decorators/public.decorator";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard";
import { ScopeGuard } from "../../core/scope/scope.guard";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { OptionalOrderAuthGuard } from "../orders/guards/orders-access.guard";

function toPlainOrder(order: unknown): Record<string, unknown> {
  const doc = order as { toObject?: () => Record<string, unknown> };
  const obj =
    typeof doc?.toObject === "function"
      ? doc.toObject()
      : { ...(order as Record<string, unknown>) };
  delete obj["guestTokenHash"];
  return obj;
}

/**
 * CartController
 *
 * Routes:
 *   POST   /cart/items                  — add item (guest or authenticated)
 *   GET    /cart                        — read cart
 *   DELETE /cart/items/:variantId       — remove item
 *   POST   /cart/coupon                 — apply coupon code
 *   DELETE /cart/coupon                 — remove coupon
 *   POST   /cart/merge                  — merge guest cart into customer cart after sign-in
 *   POST   /cart/checkout               — convert cart to order
 *
 * Both guest (sessionId) and authenticated (JWT) callers are supported.
 */
@ApiTags("Cart")
@Controller("cart")
@UseGuards(JwtAuthGuard, ScopeGuard)
export class CartController {
  constructor(private readonly cartService: CartService) {}

  /**
   * POST /api/v1/cart/items
   * Add (or increment qty of) an item in the cart.
   * Guests supply `sessionId` in the body; authenticated callers omit it.
   */
  @Post("items")
  @Public()
  @UseGuards(OptionalOrderAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Add item to cart" })
  @ApiOkResponse({ description: "Updated cart" })
  addItem(@Body() dto: AddToCartDto, @CurrentUser() ctx: ScopeContext | null) {
    const customerId = ctx?.roles.includes("customer") ? ctx.userId : null;
    return this.cartService.addItem(dto, customerId);
  }

  /**
   * GET /api/v1/cart?storeId=&sessionId=
   * Read the current cart.
   */
  @Get()
  @Public()
  @UseGuards(OptionalOrderAuthGuard)
  @ApiOperation({ summary: "Get cart contents" })
  @ApiOkResponse({ description: "Cart document" })
  @ApiQuery({ name: "storeId", required: true, description: "Store ObjectId" })
  @ApiQuery({
    name: "countryId",
    required: true,
    description: "Country ObjectId",
  })
  @ApiQuery({
    name: "sessionId",
    required: false,
    description: "Guest session UUID",
  })
  getCart(
    @Query("storeId") storeId: string,
    @Query("countryId") countryId: string,
    @CurrentUser() ctx: ScopeContext | null,
    @Query("sessionId") sessionId?: string,
  ) {
    const customerId = ctx?.roles.includes("customer") ? ctx.userId : null;
    return this.cartService.getCart(
      storeId,
      countryId,
      customerId,
      sessionId ?? null,
    );
  }

  /**
   * DELETE /api/v1/cart/items/:variantId?storeId=&sessionId=
   * Remove a specific variant from the cart.
   */
  @Delete("items/:variantId")
  @Public()
  @UseGuards(OptionalOrderAuthGuard)
  @ApiOperation({ summary: "Remove item from cart" })
  @ApiQuery({ name: "storeId", required: true })
  @ApiQuery({ name: "sessionId", required: false })
  removeItem(
    @Param("variantId") variantId: string,
    @Query("storeId") storeId: string,
    @CurrentUser() ctx: ScopeContext | null,
    @Query("sessionId") sessionId?: string,
  ) {
    const customerId = ctx?.roles.includes("customer") ? ctx.userId : null;
    return this.cartService.removeItem(
      storeId,
      variantId,
      customerId,
      sessionId ?? null,
    );
  }

  /**
   * POST /api/v1/cart/coupon
   * Apply a coupon code to the cart (stored on the cart, validated at checkout).
   */
  @Post("coupon")
  @Public()
  @UseGuards(OptionalOrderAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Apply a coupon code to the cart" })
  applyCoupon(
    @Body() body: { storeId: string; code: string; sessionId?: string },
    @CurrentUser() ctx: ScopeContext | null,
  ) {
    const customerId = ctx?.roles.includes("customer") ? ctx.userId : null;
    return this.cartService.applyCoupon(
      body.storeId,
      body.code,
      customerId,
      body.sessionId ?? null,
    );
  }

  /**
   * DELETE /api/v1/cart/coupon?storeId=&sessionId=
   * Remove the applied coupon code from the cart.
   */
  @Delete("coupon")
  @Public()
  @UseGuards(OptionalOrderAuthGuard)
  @ApiOperation({ summary: "Remove coupon code from cart" })
  @ApiQuery({ name: "storeId", required: true })
  @ApiQuery({ name: "sessionId", required: false })
  removeCoupon(
    @Query("storeId") storeId: string,
    @CurrentUser() ctx: ScopeContext | null,
    @Query("sessionId") sessionId?: string,
  ) {
    const customerId = ctx?.roles.includes("customer") ? ctx.userId : null;
    return this.cartService.applyCoupon(
      storeId,
      "",
      customerId,
      sessionId ?? null,
    );
  }

  /**
   * POST /api/v1/cart/merge
   * Merge a guest cart into the authenticated customer's cart (called after sign-in).
   */
  @Post("merge")
  @ApiBearerAuth("access-token")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Merge guest cart into customer cart after sign-in",
  })
  mergeCart(
    @Body() body: { storeId: string; sessionId: string },
    @CurrentUser() ctx: ScopeContext,
  ) {
    return this.cartService.mergeCarts(
      body.storeId,
      body.sessionId,
      ctx.userId,
    );
  }

  /**
   * POST /api/v1/cart/checkout
   * Convert the current cart into an order.
   * Accepts both authenticated customers and guests (sessionId + guestEmail).
   */
  @Post("checkout")
  @Public()
  @UseGuards(OptionalOrderAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "Checkout — convert cart to order" })
  @ApiCreatedResponse({ description: "Order created from cart" })
  async checkout(
    @Body() dto: CartCheckoutDto,
    @CurrentUser() ctx: ScopeContext | null,
  ) {
    const result = await this.cartService.checkout(dto, ctx);
    const body: Record<string, unknown> = { ...toPlainOrder(result.order) };
    if (result.guestToken) body["guestToken"] = result.guestToken;
    if (result.guestJwt) body["guestJwt"] = result.guestJwt;
    return body;
  }
}
