import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type StockLevelDocument = StockLevel & Document;

/**
 * StockLevel — derived per-(storeId, variantId) summary of physical stock.
 *
 * `available` is a virtual field computed at read time as `onHand - reserved`;
 * it is NEVER persisted (Requirement 20.2 / Property 27). Only updatedAt is
 * maintained (no createdAt) — the creation time of a summary row carries no
 * business meaning.
 */
@Schema({
  collection: "stock_levels",
  timestamps: { createdAt: false, updatedAt: true },
})
export class StockLevel {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Variant", required: true })
  variantId!: Types.ObjectId;

  @Prop({ type: Number, default: 0 })
  onHand!: number;

  @Prop({ type: Number, default: 0 })
  reserved!: number;

  @Prop({ type: Number, default: 0 })
  inTransit!: number;

  /** Running weighted-average unit cost in minor currency units. */
  @Prop({ type: Number, default: 0 })
  averageCost!: number;

  /** Low-stock alert threshold; null means "no alert configured". */
  @Prop({ type: Number, default: null })
  lowStockThreshold!: number | null;

  /**
   * When true and available stock reaches zero, the storefront shows
   * "Preorder" instead of "Out of stock". Orders can still be placed;
   * they are fulfilled once new stock arrives.
   */
  @Prop({ type: Boolean, default: false })
  preorderEnabled!: boolean;

  /**
   * Estimated lead time in calendar days shown to the customer on the
   * preorder confirmation. Only meaningful when preorderEnabled is true.
   */
  @Prop({ type: Number, default: null })
  preorderLeadDays!: number | null;

  /** Computed at read time — never persisted. */
  get available(): number {
    return this.onHand - this.reserved;
  }
}

export const StockLevelSchema = SchemaFactory.createForClass(StockLevel);

// Virtual: available = onHand - reserved (Requirement 20.2 / Property 27).
// Virtuals are excluded from persistence and from default toJSON/toObject
// output, so raw documents never carry an `available` field.
StockLevelSchema.virtual("available").get(function (this: StockLevelDocument) {
  return this.onHand - this.reserved;
});

// One summary document per (storeId, variantId) — database-enforced (Requirement 20.4)
StockLevelSchema.index({ storeId: 1, variantId: 1 }, { unique: true });
// Single-field storeId index is declared via `index: true` on the @Prop above.
