import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type StockItemPriceDocument = StockItemPrice & Document;

/**
 * StockItemPrice — append-only pricing record.
 *
 * timestamps: false because this is an append-only ledger; there is
 * intentionally no updatedAt field. createdAt is set explicitly.
 */
@Schema({ timestamps: false, collection: "stock_item_prices" })
export class StockItemPrice {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", default: null, index: true })
  countryId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: "Variant", required: true })
  variantId!: Types.ObjectId;

  /**
   * Price in minor currency units (e.g. kobo, cents). Must be a positive
   * integer ≥ 1. Stored as an integer — no floats.
   */
  @Prop({ type: Number, required: true, min: 1 })
  price!: number;

  /** ISO 4217 currency code, e.g. 'NGN', 'USD'. */
  @Prop({ type: String, required: true })
  currency!: string;

  /** Start of the date range during which this price is active (inclusive). */
  @Prop({ type: Date, default: null })
  effectiveFrom!: Date | null;

  /** End of the date range during which this price is active (inclusive). */
  @Prop({ type: Date, default: null })
  effectiveTo!: Date | null;

  /** User who created this price record. */
  @Prop({ type: Types.ObjectId, ref: "User", required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Date, default: Date.now })
  createdAt!: Date;
}

export const StockItemPriceSchema =
  SchemaFactory.createForClass(StockItemPrice);

// Compound indexes per design.md § StockItemPrice
StockItemPriceSchema.index({ storeId: 1, variantId: 1, createdAt: 1 });
StockItemPriceSchema.index({
  storeId: 1,
  variantId: 1,
  effectiveFrom: 1,
  effectiveTo: 1,
});
