import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Schema as MongooseSchema, Types } from "mongoose";

export type CustomRequestDocument = CustomRequest & Document;

/**
 * All valid CustomRequest status values, mirroring the state machine defined
 * in design.md § CustomRequestsModule.
 */
export const CUSTOM_REQUEST_STATUS_VALUES = [
  "draft",
  "submitted",
  "under_review",
  "quote_sent",
  "quote_accepted",
  "in_production",
  "completed",
  "cancelled",
] as const;

export type CustomRequestStatus =
  (typeof CUSTOM_REQUEST_STATUS_VALUES)[number];

/**
 * CustomRequest — buyer-initiated bespoke product enquiry that can evolve
 * through a quote lifecycle and ultimately convert to a paid Order.
 *
 * Requirements: 3.1, 3.5
 *
 * Notes:
 * - Either `customerId` (authenticated) or `guestEmail` (guest) must be
 *   present, but both are nullable at the schema level to support both paths.
 * - `measurements` is a free-form key→value map (string → number).
 * - `budget` and monetary comparisons use minor currency units (integers).
 * - `priceLocked` / `measurementsLocked` are set to `true` after payment
 *   confirmation; any PATCH that includes locked fields while locked must be
 *   rejected with PRICE_LOCKED (Requirement 4.6).
 * - No DELETE endpoint is registered for this collection (HTTP 405 on any
 *   DELETE attempt — Requirement 3.5).
 */
@Schema({ timestamps: true, collection: "custom_requests" })
export class CustomRequest {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  /** Authenticated buyer; null for guest submissions. */
  @Prop({ type: Types.ObjectId, ref: "User", default: null, index: true })
  customerId!: Types.ObjectId | null;

  /** Guest email; null for authenticated buyers. */
  @Prop({ type: String, default: null })
  guestEmail!: string | null;

  @Prop({ type: String, required: true })
  title!: string;

  @Prop({ type: String, required: true })
  description!: string;

  /**
   * Free-form measurement map, e.g. { "chest_cm": 92, "waist_cm": 76 }.
   * Stored as a Mongoose Map to allow arbitrary keys.
   * Mutation is blocked when `measurementsLocked = true`.
   */
  @Prop({ type: MongooseSchema.Types.Map, of: Number, default: {} })
  measurements!: Map<string, number>;

  @Prop({ type: [String], default: [] })
  referenceImageUrls!: string[];

  /** Optional buyer budget in minor currency units (integer). */
  @Prop({ type: Number, default: null, min: 0 })
  budget!: number | null;

  @Prop({ type: String, required: true })
  currency!: string;

  @Prop({
    type: String,
    enum: CUSTOM_REQUEST_STATUS_VALUES,
    default: "submitted",
    index: true,
  })
  status!: CustomRequestStatus;

  @Prop({ type: Types.ObjectId, ref: "User", default: null })
  assignedStaffId!: Types.ObjectId | null;

  /**
   * Set to `true` after payment is confirmed for the linked Order.
   * Once true, any PATCH including `lines[].unitPrice` must be rejected
   * with PRICE_LOCKED (Requirement 4.6).
   */
  @Prop({ type: Boolean, default: false })
  priceLocked!: boolean;

  /**
   * Set to `true` after payment is confirmed for the linked Order.
   * Once true, any PATCH including `measurements` must be rejected
   * with PRICE_LOCKED (Requirement 4.6).
   */
  @Prop({ type: Boolean, default: false })
  measurementsLocked!: boolean;

  @Prop({ type: String, default: null })
  notes!: string | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const CustomRequestSchema = SchemaFactory.createForClass(CustomRequest);

// ─── Indexes ──────────────────────────────────────────────────────────────────
// storeId, countryId, customerId, status single-field indexes are declared
// via `index: true` on the corresponding @Prop definitions above
// (Requirements 3.1 schema index requirements).
//
// Additional compound index to accelerate store-scoped status queries.
CustomRequestSchema.index({ storeId: 1, status: 1 });

// ─── No hard delete ───────────────────────────────────────────────────────────
// No DELETE endpoint is registered for this collection.  Any DELETE attempt
// on the CustomRequestsController must return HTTP 405 (Requirement 3.5).
