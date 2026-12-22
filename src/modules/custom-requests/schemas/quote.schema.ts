import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type QuoteDocument = Quote & Document;

export const QUOTE_STATUS_VALUES = [
  "draft",
  "sent",
  "accepted",
  "rejected",
  "expired",
  "superseded",
] as const;

export type QuoteStatus = (typeof QUOTE_STATUS_VALUES)[number];

/**
 * Embedded quote line — a bespoke product/service line within a quote.
 * All monetary values are non-negative integers in minor currency units.
 */
@Schema({ _id: true })
export class QuoteLine {
  @Prop({ type: String, required: true })
  description!: string;

  @Prop({ type: Number, required: true, min: 1 })
  qty!: number;

  /** Unit price in minor currency units (integer, non-negative). */
  @Prop({ type: Number, required: true, min: 0 })
  unitPrice!: number;

  /** ISO 4217 currency code for this line. */
  @Prop({ type: String, required: true })
  currency!: string;
}

export type QuoteLineDocument = QuoteLine & Document;

export const QuoteLineSchema = SchemaFactory.createForClass(QuoteLine);

/**
 * Quote — a versioned price-and-specification offer sent to a buyer in
 * response to a CustomRequest.
 *
 * Key invariants (Requirements 4.1, 4.3):
 * - `version` is a positive integer that is strictly monotonically increasing
 *   per `customRequestId` (Property 2: Quote Version Is Monotonically Increasing).
 * - At most one Quote per `customRequestId` may have `status = 'sent'` at any
 *   time; sending a new quote supersedes any existing sent quote (Property 3:
 *   At Most One Sent Quote Per CustomRequest).
 *
 * All monetary fields (`unitPrice`, `deliveryFee`, `total`) are non-negative
 * integers in minor currency units.
 *
 * No DELETE endpoint — HTTP 405 (Requirement 4.7).
 */
@Schema({ timestamps: true, collection: "quotes" })
export class Quote {
  @Prop({
    type: Types.ObjectId,
    ref: "CustomRequest",
    required: true,
    index: true,
  })
  customRequestId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  /**
   * Monotonically increasing per `customRequestId`.
   * Computed at creation time as MAX(version) + 1 for the customRequestId.
   * See QuotesService.createQuote() (design.md — Quote versioning algorithm).
   */
  @Prop({ type: Number, required: true, min: 1 })
  version!: number;

  @Prop({ type: [QuoteLineSchema], default: [] })
  lines!: QuoteLineDocument[];

  /** Delivery fee in minor currency units (integer, non-negative). Default 0. */
  @Prop({ type: Number, default: 0, min: 0 })
  deliveryFee!: number;

  /**
   * Total in minor currency units (integer, non-negative).
   * Computed on write as sum(line.qty * line.unitPrice) + deliveryFee.
   */
  @Prop({ type: Number, required: true, min: 0 })
  total!: number;

  /** ISO 4217 currency code for the entire quote. */
  @Prop({ type: String, required: true })
  currency!: string;

  /** Date/time after which this quote automatically expires. */
  @Prop({ type: Date, required: true })
  validUntil!: Date;

  @Prop({
    type: String,
    enum: QUOTE_STATUS_VALUES,
    default: "draft",
    index: true,
  })
  status!: QuoteStatus;

  @Prop({ type: String, default: null })
  notes!: string | null;

  @Prop({ type: Types.ObjectId, ref: "User", required: true })
  createdBy!: Types.ObjectId;

  createdAt!: Date;
  updatedAt!: Date;
}

export const QuoteSchema = SchemaFactory.createForClass(Quote);

// ─── Indexes ─────────────────────────────────────────────────────────────────
// Compound unique index: one version number per customRequestId (Requirement 4.1 / Property 2)
QuoteSchema.index({ customRequestId: 1, version: 1 }, { unique: true });

// Single-field indexes are declared via `index: true` on the corresponding
// @Prop definitions above: customRequestId, storeId, countryId, status.

// ─── No hard delete ───────────────────────────────────────────────────────────
// DELETE requests on /api/v1/custom-requests/:crId/quotes/* return HTTP 405.
// No delete hook or cascade is registered here (Requirement 4.7).
