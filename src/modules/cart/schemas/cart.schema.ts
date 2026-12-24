import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type CartDocument = Cart & Document;

/**
 * CartItem — one line in a shopping cart.
 * Prices are NOT stored here; they are resolved at checkout time.
 */
@Schema({ _id: true })
export class CartItem {
  @Prop({ type: Types.ObjectId, ref: "Variant", required: true })
  variantId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "StoreProduct", required: true })
  storeProductId!: Types.ObjectId;

  @Prop({ type: Number, required: true, min: 1 })
  qty!: number;
}

export const CartItemSchema = SchemaFactory.createForClass(CartItem);

/**
 * Cart — per-session or per-user shopping cart for a single store.
 *
 * A cart is identified by either:
 *   - `customerId`  — authenticated customer's permanent cart
 *   - `sessionId`   — anonymous guest session ID (UUID from the client)
 *
 * Only one of the two will be set. TTL index expires abandoned carts after
 * 7 days. When a guest authenticates the client should call
 * POST /cart/merge to fold the guest cart into the customer's cart.
 */
@Schema({ timestamps: true, collection: "carts" })
export class Cart {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  /** Set for authenticated customers. */
  @Prop({ type: Types.ObjectId, ref: "User", default: null, index: true })
  customerId!: Types.ObjectId | null;

  /** Set for anonymous guest sessions. */
  @Prop({ type: String, default: null, index: true })
  sessionId!: string | null;

  @Prop({ type: [CartItemSchema], default: [] })
  items!: CartItem[];

  /** Optional coupon code applied to this cart. */
  @Prop({ type: String, default: null })
  couponCode!: string | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const CartSchema = SchemaFactory.createForClass(Cart);

// TTL: auto-delete carts not updated in 7 days
CartSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });

// One active cart per customer per store
CartSchema.index(
  { customerId: 1, storeId: 1 },
  { unique: true, sparse: true },
);

// One active cart per session per store
CartSchema.index(
  { sessionId: 1, storeId: 1 },
  { unique: true, sparse: true },
);
