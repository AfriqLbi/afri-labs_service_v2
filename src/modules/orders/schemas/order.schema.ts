import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Schema as MongooseSchema, Types } from "mongoose";

export type OrderDocument = Order & Document;

/**
 * Canonical Order status values, derived from the OrderStateMachine
 * TRANSITIONS map in design.md § Order State Machine (Requirement 25.1).
 * Exported for reuse by OrderStateMachine (Task 20.3).
 */
export const ORDER_STATUS_VALUES = [
  "pending_payment",
  "paid",
  "confirmed",
  "in_production",
  "ready",
  "packed",
  "shipped",
  "delivered",
  "completed",
  "cancelled",
  "expired",
  "refund_requested",
  "refunded",
  "partially_refunded",
  "returned",
] as const;

export type OrderStatus = (typeof ORDER_STATUS_VALUES)[number];

/**
 * Embedded order line — a full snapshot of the variant at order-creation
 * time. `unitPrice` and `lineTotal` are monetary integers in minor currency
 * units and are frozen at snapshot time; they are never re-resolved after
 * the order is placed (Requirement 24.1 / Property 22).
 */
@Schema({ _id: true })
export class OrderLine {
  @Prop({ type: Types.ObjectId, ref: "Variant", required: true })
  variantId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "StoreProduct", required: true })
  storeProductId!: Types.ObjectId;

  @Prop({ type: String, required: true })
  sku!: string;

  @Prop({ type: String, required: true })
  name!: string;

  @Prop({ type: MongooseSchema.Types.Mixed, default: {} })
  attributes!: Record<string, unknown>;

  /** Unit price snapshot in minor currency units (integer). */
  @Prop({ type: Number, required: true, min: 0 })
  unitPrice!: number;

  /** ISO 4217 currency code snapshot for the line. */
  @Prop({ type: String, required: true })
  currency!: string;

  @Prop({ type: Number, required: true, min: 1 })
  qty!: number;

  /** Line total snapshot in minor currency units (unitPrice * qty). */
  @Prop({ type: Number, required: true, min: 0 })
  lineTotal!: number;

  @Prop({ type: Types.ObjectId, ref: "Reservation", default: null })
  reservationId!: Types.ObjectId | null;
}

export type OrderLineDocument = OrderLine & Document;

export const OrderLineSchema = SchemaFactory.createForClass(OrderLine);

// ─── Gift sub-document (Phase 2 / Requirements 10.1, 10.5) ───────────────────

/**
 * Optional gift decoration on an Order.
 *
 * When present, the Order is a gift: shipment notifications are duplicated
 * to `recipientEmail` using a gift-aware template that omits prices when
 * `hidePrices = true` (Requirements 10.3, 10.4, 12.9).
 *
 * `deliveryCountryId` records a delivery country that may differ from the
 * Order's own `countryId`; when set, delivery zone matching uses this value
 * (Requirement 10.5).
 */
@Schema({ _id: false })
export class OrderGift {
  @Prop({ type: String, required: true })
  recipientName!: string;

  @Prop({ type: String, required: true })
  recipientEmail!: string;

  /** Personal message shown to the recipient; max 500 characters. */
  @Prop({ type: String, default: null, maxlength: 500 })
  message!: string | null;

  /** When true, price information is withheld from recipient-facing output. */
  @Prop({ type: Boolean, default: true })
  hidePrices!: boolean;

  /** Delivery country for zone matching; null means "same as the order". */
  @Prop({ type: Types.ObjectId, ref: "Country", default: null })
  deliveryCountryId!: Types.ObjectId | null;
}

export const OrderGiftSchema = SchemaFactory.createForClass(OrderGift);

// ─── POS payment sub-document (Phase 2 / Requirement 8.3) ─────────────────────

export const POS_PAYMENT_METHOD_VALUES = [
  "cash",
  "card_terminal",
  "bank_transfer",
] as const;

export type PosPaymentMethod = (typeof POS_PAYMENT_METHOD_VALUES)[number];

/**
 * Immediate payment record for POS (walk-in) orders.
 *
 * POS orders are paid at creation time; there is no pending_payment stage
 * and no Reservation holds (Requirement 8.3). `changeGiven` is populated
 * only for cash payments and equals `paidAmount - total` exactly
 * (Requirement 8.4 / Property 9).
 */
@Schema({ _id: false })
export class PosPayment {
  @Prop({
    type: String,
    enum: POS_PAYMENT_METHOD_VALUES,
    required: true,
  })
  method!: PosPaymentMethod;

  /** Amount tendered, in minor currency units. */
  @Prop({ type: Number, required: true, min: 0 })
  paidAmount!: number;

  /** Cash only: exact arithmetic difference paidAmount - total. */
  @Prop({ type: Number, default: 0, min: 0 })
  changeGiven!: number;
}

export const PosPaymentSchema = SchemaFactory.createForClass(PosPayment);

const DeliveryAddressSchema = {
  recipientName: String,
  line1: String,
  line2: String,
  city: String,
  state: String,
  country: String,
  postalCode: String,
  phone: String,
};

/**
 * Order — customer or guest purchase against a single store.
 *
 * All monetary fields (unitPrice, lineTotal, deliveryFee, subtotal, total)
 * are non-negative integers in minor currency units (Requirement 37.1).
 *
 * `version` supports optimistic locking: updates must match the expected
 * version and $inc it, otherwise HTTP 409 ORDER_VERSION_CONFLICT
 * (Requirement 25.5 / Property 30).
 *
 * `guestTokenHash` stores the bcrypt hash of the raw guest-tracking UUID and
 * is excluded from query results via select: false (Requirement 13.2).
 */
@Schema({
  collection: "orders",
  timestamps: true,
})
export class Order {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  /** Physical store that will fulfill the order; null until routed. */
  @Prop({ type: Types.ObjectId, ref: "Store", default: null })
  fulfillingStoreId!: Types.ObjectId | null;

  /** Authenticated buyer; null for guest checkout. */
  @Prop({ type: Types.ObjectId, ref: "User", default: null, index: true })
  customerId!: Types.ObjectId | null;

  /** Guest checkout contact address; null for authenticated buyers. */
  @Prop({ type: String, default: null })
  guestEmail!: string | null;

  /** bcrypt hash of the raw guest tracking UUID — never selected. */
  @Prop({ type: String, default: null, select: false })
  guestTokenHash!: string | null;

  @Prop({ type: [OrderLineSchema], default: [] })
  lines!: OrderLineDocument[];

  /** Delivery fee snapshot in minor currency units (integer). */
  @Prop({ type: Number, required: true, min: 0, default: 0 })
  deliveryFee!: number;

  @Prop({ type: String, default: null })
  deliveryMethod!: string | null;

  @Prop({ type: DeliveryAddressSchema, default: {} })
  deliveryAddress!: Record<string, string | null>;

  @Prop({ type: Number, required: true, min: 0 })
  subtotal!: number;

  @Prop({ type: Number, required: true, min: 0 })
  total!: number;

  @Prop({ type: String, required: true })
  currency!: string;

  @Prop({ type: String, default: null })
  notes!: string | null;

  /**
   * Sales channel on which this Order was placed (Phase 2 extension).
   * - `online`         — standard web/mobile checkout (default)
   * - `pos`            — walk-in POS sale (task 12.1)
   * - `custom_request` — order created from an accepted Quote (task 5.3)
   */
  @Prop({
    type: String,
    enum: ["online", "pos", "custom_request"],
    default: "online",
  })
  channel!: "online" | "pos" | "custom_request";

  /**
   * Back-reference to the originating CustomRequest when
   * `channel = 'custom_request'` (Phase 2 extension).
   * Null for all other channels.
   */
  @Prop({ type: Types.ObjectId, ref: "CustomRequest", default: null })
  customRequestId!: Types.ObjectId | null;

  /**
   * Optional gift decoration (Phase 2, Requirement 10.1). Null for regular
   * orders. Populated by OrdersService.createOrder() after validating the
   * Country's `featureFlags.giftsEnabled` flag (Requirement 10.2).
   */
  @Prop({ type: OrderGiftSchema, default: null })
  gift!: OrderGift | null;

  /**
   * Immediate payment record for POS orders (Phase 2, Requirement 8.3).
   * Null for every other channel.
   */
  @Prop({ type: PosPaymentSchema, default: null })
  posPayment!: PosPayment | null;

  /**
   * Timestamp at which the Order reached `delivered` status; set by
   * ShipmentService.updateStatus() when a shipment is marked delivered.
   * Used as the anchor for the per-country return window (Requirement 9.2).
   */
  @Prop({ type: Date, default: null })
  deliveredAt!: Date | null;

  @Prop({ type: String, required: true, unique: true })
  orderNumber!: string;

  /** Optimistic-lock counter; incremented on every status transition. */
  @Prop({ type: Number, default: 0 })
  version!: number;

  @Prop({
    type: String,
    enum: ORDER_STATUS_VALUES,
    default: "pending_payment",
    index: true,
  })
  status!: OrderStatus;

  createdAt!: Date;
  updatedAt!: Date;
}

export const OrderSchema = SchemaFactory.createForClass(Order);

// unique(orderNumber) is declared on the @Prop itself (unique: true implies
// the database-enforced unique index — Requirement 24.3).
// Store activity timeline index (Requirement 38.2)
OrderSchema.index({ storeId: 1, createdAt: 1 });
// storeId / countryId / customerId / status single-field indexes are declared
// via `index: true` on the corresponding @Prop definitions above
// (Requirements 24.3, 38.1, 38.2).

// ─── Snapshot immutability ───────────────────────────────────────────────────
// lines[].unitPrice / lineTotal are frozen snapshots. No update path may
// rewrite them once the Order is persisted (Requirement 24.1 / Property 22).
