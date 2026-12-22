import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type ShipmentDocument = Shipment & Document;

export const SHIPMENT_STATUS_VALUES = [
  "created",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "failed",
  "returned",
] as const;

export type ShipmentStatus = (typeof SHIPMENT_STATUS_VALUES)[number];

/**
 * Embedded tracking event sub-document.
 *
 * Events are append-only: new entries are added exclusively via `$push`.
 * No `$pull` operations are performed on this array — the full audit trail
 * must be preserved (Requirement 7.5).
 */
@Schema({ _id: false })
export class ShipmentEvent {
  /** Short status label for this event (e.g. "picked_up", "customs_cleared"). */
  @Prop({ type: String, required: true })
  status!: string;

  /** Human-readable description of the event. */
  @Prop({ type: String, required: true })
  description!: string;

  /** UTC timestamp when the event occurred. */
  @Prop({ type: Date, required: true })
  timestamp!: Date;

  /** Optional location string (e.g. city or facility name). */
  @Prop({ type: String, default: null })
  location!: string | null;
}

export const ShipmentEventSchema = SchemaFactory.createForClass(ShipmentEvent);

/**
 * Shipment — tracks the physical dispatch of a single order from the moment
 * it is handed to a carrier until it is delivered or returned.
 *
 * Requirements: 7.1, 7.5
 *
 * Key design points:
 * - Each order has at most one shipment (`orderId` carries a unique index).
 * - `events` is append-only; use `$push` to add entries, never `$pull`.
 * - `proofOfDelivery` stores a Cloudinary public ID, not a full URL.
 * - No DELETE endpoint — HTTP 405 on any DELETE attempt (Requirement 7.5).
 */
@Schema({ timestamps: true, collection: "shipments" })
export class Shipment {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  /**
   * One-to-one relationship with an Order.
   * Enforced by a unique index on this field.
   */
  @Prop({
    type: Types.ObjectId,
    ref: "Order",
    required: true,
    unique: true,
    index: true,
  })
  orderId!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: "DeliveryMethod",
    required: true,
  })
  deliveryMethodId!: Types.ObjectId;

  /** Name of the external carrier (e.g. "DHL", "GIG Logistics"). Null for own-rider. */
  @Prop({ type: String, default: null })
  carrier!: string | null;

  /** Carrier-issued tracking number or reference code. */
  @Prop({ type: String, default: null })
  trackingReference!: string | null;

  /** URL the customer can visit to track the shipment on the carrier's site. */
  @Prop({ type: String, default: null })
  trackingUrl!: string | null;

  /** Expected delivery date provided by the carrier. */
  @Prop({ type: Date, default: null })
  estimatedDeliveryDate!: Date | null;

  /**
   * Ordered list of tracking events recorded for this shipment.
   * Append-only: new events are pushed; existing events are never modified
   * or removed (Requirement 7.5).
   */
  @Prop({ type: [ShipmentEventSchema], default: [] })
  events!: ShipmentEvent[];

  /**
   * Cloudinary public ID of the proof-of-delivery image uploaded by the
   * rider or courier. Null until delivery is confirmed.
   */
  @Prop({ type: String, default: null })
  proofOfDelivery!: string | null;

  /**
   * Lifecycle status of the shipment.
   * Indexed to allow fast filtering by status across all shipments.
   */
  @Prop({
    type: String,
    enum: SHIPMENT_STATUS_VALUES,
    default: "created",
    index: true,
  })
  status!: ShipmentStatus;

  createdAt!: Date;
  updatedAt!: Date;
}

export const ShipmentSchema = SchemaFactory.createForClass(Shipment);

// ─── Indexes ─────────────────────────────────────────────────────────────────
// orderId unique index is declared via `unique: true` on the @Prop definition
// above, enforcing the one-to-one Shipment ↔ Order relationship (Req 7.1).
//
// storeId, countryId, and status single-field indexes are declared via
// `index: true` on the corresponding @Prop definitions above (Req 7.1).

// ─── No hard delete ───────────────────────────────────────────────────────────
// No DELETE endpoint is registered for this collection.  Any DELETE attempt on
// ShipmentController must return HTTP 405 (Requirement 7.5).
