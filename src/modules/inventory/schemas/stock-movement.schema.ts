import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type StockMovementDocument = StockMovement & Document;

export const STOCK_MOVEMENT_TYPE_VALUES = [
  "receive",
  "sale",
  "return",
  "adjustment",
  "damage",
  "loss",
  "transfer_out",
  "transfer_in",
  "reservation",
  "reservation_release",
  "count_adjustment",
] as const;

export type StockMovementType = (typeof STOCK_MOVEMENT_TYPE_VALUES)[number];

/**
 * StockMovement — append-only stock ledger entry.
 *
 * timestamps: false because this is an append-only ledger; there is
 * intentionally no updatedAt field. createdAt is set explicitly on insert
 * and never mutated afterwards.
 */
@Schema({ timestamps: false, collection: "stock_movements" })
export class StockMovement {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Variant", required: true })
  variantId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: STOCK_MOVEMENT_TYPE_VALUES,
    required: true,
  })
  type!: StockMovementType;

  /** Number of units moved. Positive integer >= 1. */
  @Prop({ type: Number, required: true, min: 1 })
  qty!: number;

  /** Unit cost in minor currency units. Nullable — not every movement carries a cost basis. */
  @Prop({ type: Number, default: null })
  unitCost!: number | null;

  /** Free-text reference label (e.g. PO number, supplier name). */
  @Prop({ type: String, required: true })
  reference!: string;

  /** External document / entity ID this movement relates to (e.g. orderId). */
  @Prop({ type: String, required: true, index: true })
  referenceId!: string;

  @Prop({ type: String, default: null })
  notes!: string | null;

  @Prop({ type: Date, default: Date.now })
  createdAt!: Date;
}

export const StockMovementSchema = SchemaFactory.createForClass(StockMovement);

// Compound + lookup indexes per design.md § StockMovement and Requirement 19.4
StockMovementSchema.index({ storeId: 1, variantId: 1, createdAt: 1 });
// referenceId and storeId single-field indexes are declared via `index: true`
// on the corresponding @Prop definitions above.

// ─── Intentionally no update/delete paths ────────────────────────────────────
// The collection is append-only by design (Requirement 19.3 / Property 23).
