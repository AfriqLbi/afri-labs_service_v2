import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Cart, CartDocument } from "./schemas/cart.schema";
import { Store, StoreDocument } from "../organisation/schemas/store.schema";
import { AddToCartDto } from "./dto/add-to-cart.dto";
import { CartCheckoutDto } from "./dto/cart-checkout.dto";
import { OrdersService, CreateOrderResult } from "../orders/orders.service";
import { ScopeContext } from "../../shared/types/scope-context.types";
import { ErrorCode } from "../../shared/types/error-codes";

/**
 * CartService — manage per-customer and per-session shopping carts.
 *
 * A cart is keyed by either customerId (authenticated) or sessionId (guest).
 * Both map to a single cart document per store. Items are merged (qty added)
 * when the same variant is added again.
 *
 * checkout() converts the cart into a CreateOrderDto and delegates to
 * OrdersService.createOrder(), then clears the cart on success.
 */
@Injectable()
export class CartService {
  constructor(
    @InjectModel(Cart.name)
    private readonly cartModel: Model<CartDocument>,
    @InjectModel(Store.name)
    private readonly storeModel: Model<StoreDocument>,
    private readonly ordersService: OrdersService,
  ) {}

  // ─── Resolve the cart key ─────────────────────────────────────────────────

  private buildFilter(
    storeId: string,
    customerId: string | null,
    sessionId: string | null,
  ): Record<string, unknown> {
    if (customerId) {
      return {
        storeId: new Types.ObjectId(storeId),
        customerId: new Types.ObjectId(customerId),
      };
    }
    if (sessionId) {
      return { storeId: new Types.ObjectId(storeId), sessionId };
    }
    throw new BadRequestException({
      code: ErrorCode.VALIDATION_ERROR,
      message: "Either an authenticated session or a sessionId is required",
    });
  }

  // ─── Get or create cart ───────────────────────────────────────────────────

  async getCart(
    storeId: string,
    countryId: string,
    customerId: string | null,
    sessionId: string | null,
  ): Promise<CartDocument> {
    const filter = this.buildFilter(storeId, customerId, sessionId);
    const existing = await this.cartModel.findOne(filter).exec();
    if (existing) return existing;

    return this.cartModel.create({
      storeId: new Types.ObjectId(storeId),
      countryId: new Types.ObjectId(countryId),
      customerId: customerId ? new Types.ObjectId(customerId) : null,
      sessionId: sessionId ?? null,
      items: [],
      couponCode: null,
    });
  }

  // ─── Add / update item ────────────────────────────────────────────────────

  async addItem(
    dto: AddToCartDto,
    customerId: string | null,
  ): Promise<CartDocument> {
    const sessionId = dto.sessionId ?? null;
    const filter = this.buildFilter(dto.storeId, customerId, sessionId);

    // Upsert the cart
    let cart = await this.cartModel.findOne(filter).exec();
    if (!cart) {
      cart = await this.cartModel.create({
        storeId: new Types.ObjectId(dto.storeId),
        countryId: new Types.ObjectId(dto.countryId),
        customerId: customerId ? new Types.ObjectId(customerId) : null,
        sessionId,
        items: [],
        couponCode: null,
      });
    }

    const variantOid = new Types.ObjectId(dto.variantId);
    const existingItem = cart.items.find(
      (i) => String(i.variantId) === String(variantOid),
    );

    if (existingItem) {
      existingItem.qty += dto.qty;
    } else {
      cart.items.push({
        variantId: variantOid,
        storeProductId: new Types.ObjectId(dto.storeProductId),
        qty: dto.qty,
      } as (typeof cart.items)[0]);
    }

    await cart.save();
    return cart;
  }

  // ─── Remove item ──────────────────────────────────────────────────────────

  async removeItem(
    storeId: string,
    variantId: string,
    customerId: string | null,
    sessionId: string | null,
  ): Promise<CartDocument> {
    const filter = this.buildFilter(storeId, customerId, sessionId);
    const cart = await this.cartModel.findOne(filter).exec();
    if (!cart)
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: "Cart not found",
      });

    cart.items = cart.items.filter((i) => String(i.variantId) !== variantId);
    await cart.save();
    return cart;
  }

  // ─── Apply coupon ─────────────────────────────────────────────────────────

  async applyCoupon(
    storeId: string,
    code: string,
    customerId: string | null,
    sessionId: string | null,
  ): Promise<CartDocument> {
    const filter = this.buildFilter(storeId, customerId, sessionId);
    const cart = await this.cartModel
      .findOneAndUpdate(
        filter,
        { $set: { couponCode: code.trim().toUpperCase() } },
        { new: true },
      )
      .exec();
    if (!cart)
      throw new NotFoundException({
        code: ErrorCode.NOT_FOUND,
        message: "Cart not found",
      });
    return cart;
  }

  // ─── Clear cart ───────────────────────────────────────────────────────────

  async clearCart(
    storeId: string,
    customerId: string | null,
    sessionId: string | null,
  ): Promise<void> {
    const filter = this.buildFilter(storeId, customerId, sessionId);
    await this.cartModel.deleteOne(filter).exec();
  }

  // ─── Merge guest cart into customer cart after sign-in ───────────────────

  async mergeCarts(
    storeId: string,
    sessionId: string,
    customerId: string,
  ): Promise<CartDocument> {
    const storeOid = new Types.ObjectId(storeId);
    const customerOid = new Types.ObjectId(customerId);

    const guestCart = await this.cartModel
      .findOne({ storeId: storeOid, sessionId })
      .exec();

    // Read the existing customer cart regardless, so we can reuse its countryId.
    let customerCart = await this.cartModel
      .findOne({ storeId: storeOid, customerId: customerOid })
      .exec();

    if (!guestCart) {
      // No guest cart — return the existing customer cart, or create an empty one.
      if (customerCart) return customerCart;
      const store = await this.storeModel
        .findById(storeOid)
        .select("countryId")
        .exec();
      return this.cartModel.create({
        storeId: storeOid,
        countryId: store?.countryId ?? storeOid,
        customerId: customerOid,
        sessionId: null,
        items: [],
        couponCode: null,
      });
    }

    if (!customerCart) {
      customerCart = await this.cartModel.create({
        storeId: storeOid,
        countryId: guestCart.countryId,
        customerId: customerOid,
        sessionId: null,
        items: [],
        couponCode: guestCart.couponCode,
      });
    }

    // Merge items — add guest qty to customer cart
    for (const guestItem of guestCart.items) {
      const existing = customerCart.items.find(
        (i) => String(i.variantId) === String(guestItem.variantId),
      );
      if (existing) {
        existing.qty += guestItem.qty;
      } else {
        customerCart.items.push(guestItem);
      }
    }

    await customerCart.save();
    await this.cartModel.deleteOne({ _id: guestCart._id }).exec();
    return customerCart;
  }

  // ─── Checkout ─────────────────────────────────────────────────────────────

  /** Resolve one cart line's unit price/currency so CreateOrderLineDto validates. */
  private async pricedLines(
    storeId: string,
    countryId: string,
    items: { variantId: unknown; storeProductId: unknown; qty: number }[],
  ): Promise<
    {
      variantId: string;
      storeProductId: string;
      qty: number;
      unitPrice: number;
      currency: string;
    }[]
  > {
    return Promise.all(
      items.map(async (item) => {
        const resolved = await this.ordersService.resolveLinePrice(
          storeId,
          String(item.variantId),
          countryId,
        );
        return {
          variantId: String(item.variantId),
          storeProductId: String(item.storeProductId),
          qty: item.qty,
          unitPrice: resolved.price,
          currency: resolved.currency,
        };
      }),
    );
  }

  /**
   * Convert a cart into an order.
   * Builds a CreateOrderDto from the cart items — each line carries the
   * resolved unitPrice/currency required by CreateOrderLineDto — and delegates
   * to OrdersService.createOrder(). On success the cart is deleted.
   */
  async checkout(
    dto: CartCheckoutDto,
    ctx: ScopeContext | null,
  ): Promise<CreateOrderResult> {
    const customerId = ctx?.roles.includes("customer") ? ctx.userId : null;
    const sessionId = dto.sessionId ?? null;

    if (!customerId && !sessionId && !dto.guestEmail) {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_ERROR,
        message: "sessionId or guestEmail is required for guest checkout",
      });
    }

    // We need storeId to find the cart — it must be in the cart document
    // The client must pass storeId either via the cart lookup or we find the
    // cart by sessionId/customerId globally (across any store).
    // Here we look it up by either key across all stores.
    let cart: CartDocument | null;
    if (customerId) {
      cart = await this.cartModel
        .findOne({ customerId: new Types.ObjectId(customerId) })
        .exec();
    } else {
      cart = await this.cartModel.findOne({ sessionId }).exec();
    }

    if (!cart || cart.items.length === 0) {
      throw new BadRequestException({
        code: ErrorCode.VALIDATION_ERROR,
        message: "Cart is empty or not found — add items before checking out",
      });
    }

    const createOrderDto = {
      storeId: String(cart.storeId),
      countryId: String(cart.countryId),
      customerId: customerId ?? undefined,
      guestEmail: dto.guestEmail,
      lines: await this.pricedLines(
        String(cart.storeId),
        String(cart.countryId),
        cart.items,
      ),
      deliveryFee: dto.deliveryFee,
      deliveryMethod: dto.deliveryMethod,
      deliveryAddress: dto.deliveryAddress,
      notes: dto.notes,
      couponCode: cart.couponCode ?? dto.couponCode,
      loyaltyPointsToRedeem: dto.loyaltyPointsToRedeem,
      loyaltyRedemptionRateMinorUnits: dto.loyaltyRedemptionRateMinorUnits,
      gift: dto.gift as any,
    };

    const result = await this.ordersService.createOrder(createOrderDto as any);

    // Clear cart on successful order creation
    await this.cartModel.deleteOne({ _id: cart._id }).exec();

    return result;
  }
}
