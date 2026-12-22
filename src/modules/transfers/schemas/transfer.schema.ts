import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type TransferDocument = Transfer & Document;

/**
 * Canonical Transfer status values, following the lifecycle defined in
 * design.md § Transfer Lifecycle (Requirement 1.1).
 */
export const TRANSFER_STATUS_VALUES = [
  "draft",
  "requested",
  "approved",
  "shipped",
  "received",
  "closed",
  "rejected",
  "cancelled",
  "discrepancy",
  "lost",
] as const;

export type TransferStatus = (typeof TRANSFER_STATUS_VALUES)[number];

/**
 * Embedded transfer line — one variant being moved between stores.
 *
 * `qtyShipped` is set when the transfer is dispatched from the source store.
 * `qtyReceived` is set when the destination store receives the goods.
 * `variance` = `qtyShipped - qtyReceived`; non-zero variance triggers
 * `status = discrepancy` (Requirement 1.4, 1.5).
 *
 * `unitCost` is the per-unit cost in minor currency units; used together
 * with `landedCostTotal` to compute `averageCost` on receipt
 * (Requirement 1.4).
 */
@Schema({ _id: true })
export class TransferLine {
  @Prop({ type: Types.ObjectId, ref: "Variant", required: true })
  variantId!: Types.ObjectId;

  /** Number of units originally requested for transfer (minimum 1). */
  @Prop({ type: Number, required: true, min: 1 })
  qtyRequested!: number;

  /** Number of units actually dispatched from the source store. */
  @Prop({ type: Number, default: 0 })
  qtyShipped!: number;

  /** Number of units received at the destination store. */
  @Prop({ type: Number, default: 0 })
  qtyReceived!: number;

  /** Per-unit cost in minor currency units; captured at ship time. */
  @Prop({ type: Number, default: 0 })
  unitCost!: number;

  /** qtyShipped - qtyReceived; computed on receipt. */
  @Prop({ type: Number, default: 0 })
  variance!: number;
}

export const TransferLineSchema = SchemaFactory.createForClass(TransferLine);

/**
 * Transfer — inter-store stock movement document (Requirements 1.1–1.8).
 *
 * Tracks the full lifecycle from draft creation by a store_manager through
 * super_admin approval, shipping, receipt, and resolution.
 *
 * All monetary fields (`unitCost`, `landedCostTotal`) are non-negative
 * integers in minor currency units (Requirement 11.1 / design.md § Overview).
 *
 * No DELETE endpoint is registered for this collection — HTTP 405 on any
 * DELETE attempt (Requirement 1.7).
 */
@Schema({ timestamps: true, collection: "transfers" })
export class Transfer {
  /** Source store from which stock is being moved. */
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  fromStoreId!: Types.ObjectId;

  /** Destination store that will receive the stock. */
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  toStoreId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ type: [TransferLineSchema], default: [] })
  lines!: TransferLine[];

  /**
   * Transfer lifecycle status (Requirement 1.1).
   * Default `draft`; only a `super_admin` may approve (Requirement 1.6).
   */
  @Prop({
    type: String,
    enum: TRANSFER_STATUS_VALUES,
    default: "draft",
    index: true,
  })
  status!: TransferStatus;

  /**
   * Unique human-readable reference in the format:
   * `TRF-{STORE_CODE}-{YYYYMMDD}-{SEQ4}` (Requirement 1.2).
   * Generated atomically via the Counter collection at creation time.
   */
  @Prop({ type: String, required: true, unique: true })
  reference!: string;

  /** User (store_manager+) who created this transfer request. */
  @Prop({ type: Types.ObjectId, ref: "User", required: true })
  requestedBy!: Types.ObjectId;

  /**
   * User (super_admin) who approved this transfer.
   * Recorded alongside `approvedAt` per Requirement 1.8.
   */
  @Prop({ type: Types.ObjectId, ref: "User", default: null })
  approvedBy!: Types.ObjectId | null;

  /** Timestamp when a super_admin approved the transfer (Requirement 1.8). */
  @Prop({ type: Date, default: null })
  approvedAt!: Date | null;

  /** Timestamp when the source store dispatched the goods. */
  @Prop({ type: Date, default: null })
  shippedAt!: Date | null;

  /** Timestamp when the destination store received the goods. */
  @Prop({ type: Date, default: null })
  receivedAt!: Date | null;

  /**
   * Total landed cost for all units in this transfer, in minor currency
   * units. Pro-rated across received units to compute weighted-average cost
   * at receipt time (Requirement 1.4 / design.md § Transfer Receive Transaction).
   */
  @Prop({ type: Number, default: 0 })
  landedCostTotal!: number;

  @Prop({ type: String, default: null })
  notes!: string | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const TransferSchema = SchemaFactory.createForClass(Transfer);

// ─── Explicit indexes ────────────────────────────────────────────────────────
// unique(reference): enforced by `unique: true` on the @Prop definition above.
// Single-field indexes for fromStoreId, toStoreId, countryId, companyId, and
// status are declared via `index: true` on the corresponding @Prop definitions.
// The compound store-timeline index mirrors the Orders pattern for fast
// per-store listing queries.
TransferSchema.index({ fromStoreId: 1, createdAt: -1 });
TransferSchema.index({ toStoreId: 1, createdAt: -1 });

// ─── No hard delete ──────────────────────────────────────────────────────────
// No DELETE endpoint is registered for this collection. Any DELETE attempt on
// TransfersController must return HTTP 405 (Requirement 1.7).
