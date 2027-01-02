import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type DeliveryMethodDocument = DeliveryMethod & Document;

export const DELIVERY_METHOD_TYPE_VALUES = [
  "own_rider",
  "courier",
  "store_pickup",
  "international",
] as const;

export type DeliveryMethodType = (typeof DELIVERY_METHOD_TYPE_VALUES)[number];

/**
 * Embedded sub-document describing the estimated transit time window.
 * Both `min` and `max` are non-negative integers representing calendar days.
 */
@Schema({ _id: false })
export class EstimatedDays {
  /** Minimum estimated transit days (non-negative integer). */
  @Prop({ type: Number, required: true, min: 0 })
  min!: number;

  /** Maximum estimated transit days (non-negative integer, >= min). */
  @Prop({ type: Number, required: true, min: 0 })
  max!: number;
}

export const EstimatedDaysSchema = SchemaFactory.createForClass(EstimatedDays);

/**
 * DeliveryMethod — a named shipping option available within a country,
 * characterised by carrier type, fee calculation rules, and eligibility zones.
 *
 * Requirements: 6.1, 6.7
 *
 * Notes:
 * - `freeDeliveryThresholdMinorUnits` is nullable; when non-null, any order
 *   whose value meets or exceeds the threshold gets free delivery (Req 6.4).
 * - All monetary values are non-negative integers in minor currency units.
 * - No DELETE endpoint — HTTP 405 on any DELETE attempt (Requirement 6.7).
 */
@Schema({ timestamps: true, collection: "delivery_methods" })
export class DeliveryMethod {
  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ type: String, required: true })
  name!: string;

  @Prop({
    type: String,
    enum: DELIVERY_METHOD_TYPE_VALUES,
    required: true,
  })
  type!: DeliveryMethodType;

  /** Carrier name (e.g. "DHL", "GIG Logistics"). Null for own-rider. */
  @Prop({ type: String, default: null })
  carrier!: string | null;

  @Prop({ type: EstimatedDaysSchema, required: true })
  estimatedDays!: EstimatedDays;

  /**
   * Whether this method is currently available for checkout.
   * Indexed to allow fast filtering of active methods per country.
   */
  @Prop({ type: Boolean, default: true, index: true })
  isActive!: boolean;

  /**
   * When set, any order with a value >= this threshold gets free delivery.
   * Stored as a non-negative integer in minor currency units.
   * Null means no free-delivery threshold applies.
   */
  @Prop({ type: Number, default: null, min: 0 })
  freeDeliveryThresholdMinorUnits!: number | null;

  /** ISO 4217 currency code for fees returned by this method (e.g. "NGN", "GBP"). */
  @Prop({ type: String, required: true, default: "NGN" })
  currency!: string;

  createdAt!: Date;
  updatedAt!: Date;
}

export const DeliveryMethodSchema =
  SchemaFactory.createForClass(DeliveryMethod);

// ─── Indexes ─────────────────────────────────────────────────────────────────
// countryId, companyId, isActive single-field indexes are declared via
// `index: true` on the corresponding @Prop definitions above (Requirement 6.1).
//
// Compound index to accelerate active-method lookups scoped to a country.
DeliveryMethodSchema.index({ countryId: 1, isActive: 1 });

// ─── No hard delete ───────────────────────────────────────────────────────────
// No DELETE endpoint is registered for this collection.  Any DELETE attempt on
// DeliveryController must return HTTP 405 (Requirement 6.7).
