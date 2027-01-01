import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type ReservationDocument = Reservation & Document;

export const RESERVATION_STATUS_VALUES = [
  "active",
  "committed",
  "released",
  "expired",
] as const;

export type ReservationStatus = (typeof RESERVATION_STATUS_VALUES)[number];

/**
 * Reservation — a temporary hold on available stock placed at order creation
 * to prevent oversell (Requirement 21.3).
 */
@Schema({ timestamps: true, collection: "reservations" })
export class Reservation {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Variant", required: true, index: true })
  variantId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Order", required: true, index: true })
  orderId!: Types.ObjectId;

  /** Number of units held. Positive integer >= 1. */
  @Prop({ type: Number, required: true, min: 1 })
  qty!: number;

  /** Absolute time at which the hold is auto-released if still active. */
  @Prop({ type: Date, required: true, index: true })
  expiresAt!: Date;

  @Prop({
    type: String,
    enum: RESERVATION_STATUS_VALUES,
    default: "active",
  })
  status!: ReservationStatus;

  @Prop({ type: String, enum: ["standard", "preorder"], default: "standard" })
  type!: "standard" | "preorder";
}

export const ReservationSchema = SchemaFactory.createForClass(Reservation);

// Sweeper lookup: { status: 'active', expiresAt: { $lt: now } } (Requirement 21.5)
ReservationSchema.index({ status: 1, expiresAt: 1 });
