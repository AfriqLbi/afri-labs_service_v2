import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type ReturnRequestDocument = ReturnRequest & Document;

export const RETURN_LINE_CONDITION_VALUES = [
  "resaleable",
  "damaged",
  "missing_parts",
] as const;

export type ReturnLineCondition =
  (typeof RETURN_LINE_CONDITION_VALUES)[number];

export const REQUESTED_RESOLUTION_VALUES = [
  "refund",
  "exchange",
  "store_credit",
  "repair",
] as const;

export type RequestedResolution = (typeof REQUESTED_RESOLUTION_VALUES)[number];

export const RESOLVED_AS_VALUES = [
  ...REQUESTED_RESOLUTION_VALUES,
  "reject",
] as const;

export type ResolvedAs = (typeof RESOLVED_AS_VALUES)[number];

export const RETURN_REQUEST_STATUS_VALUES = [
  "requested",
  "approved",
  "item_received",
  "inspected",
  "resolved",
  "rejected",
] as const;

export type ReturnRequestStatus =
  (typeof RETURN_REQUEST_STATUS_VALUES)[number];

/**
 * Embedded return line — one ordered variant being returned.
 *
 * `conditionOnReceipt` is recorded by staff at inspection time (Requirement
 * 9.4) and drives the stock mutation applied at resolution (Requirements
 * 9.6, 9.7 / Property 10).
 */
@Schema({ _id: true })
export class ReturnLine {
  /** The Order line's variant reference. */
  @Prop({ type: Types.ObjectId, ref: "Variant", required: true })
  orderLineVariantId!: Types.ObjectId;

  @Prop({ type: Number, required: true, min: 1 })
  qty!: number;

  @Prop({ type: String, required: true })
  reason!: string;

  @Prop({
    type: String,
    enum: RETURN_LINE_CONDITION_VALUES,
    default: null,
  })
  conditionOnReceipt!: ReturnLineCondition | null;
}

export const ReturnLineSchema = SchemaFactory.createForClass(ReturnLine);

/**
 * ReturnRequest — post-fulfilment return or exchange claim against a
 * delivered Order (Requirements 9.1, 9.8).
 *
 * Monetary reasoning is delegated to the originating Order's line price
 * snapshots; the return document itself carries no duplicated prices.
 *
 * No DELETE endpoint is registered for this collection — HTTP 405 on any
 * DELETE attempt (Requirement 9.8).
 */
@Schema({ timestamps: true, collection: "return_requests" })
export class ReturnRequest {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Order", required: true, index: true })
  orderId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "User", default: null, index: true })
  customerId!: Types.ObjectId | null;

  @Prop({ type: [ReturnLineSchema], default: [] })
  lines!: ReturnLine[];

  @Prop({
    type: String,
    enum: REQUESTED_RESOLUTION_VALUES,
    required: true,
  })
  requestedResolution!: RequestedResolution;

  @Prop({ type: String, default: null })
  staffNotes!: string | null;

  @Prop({
    type: String,
    enum: RETURN_REQUEST_STATUS_VALUES,
    default: "requested",
    index: true,
  })
  status!: ReturnRequestStatus;

  @Prop({
    type: String,
    enum: RESOLVED_AS_VALUES,
    default: null,
  })
  resolvedAs!: ResolvedAs | null;

  @Prop({ type: Date, default: null })
  resolvedAt!: Date | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const ReturnRequestSchema =
  SchemaFactory.createForClass(ReturnRequest);

// Store-scoped status queries (Requirement 9.1 index policy).
ReturnRequestSchema.index({ storeId: 1, status: 1 });
ReturnRequestSchema.index({ orderId: 1, status: 1 });

// ─── No hard delete ──────────────────────────────────────────────────────────
// No DELETE endpoint is registered for this collection. Any DELETE attempt on
// ReturnsController must return HTTP 405 (Requirement 9.8).
