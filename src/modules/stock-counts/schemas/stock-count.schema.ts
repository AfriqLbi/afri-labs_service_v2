import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type StockCountDocument = StockCount & Document;

export const STOCK_COUNT_STATUS_VALUES = [
  "draft",
  "in_progress",
  "under_review",
  "approved",
  "cancelled",
] as const;

export type StockCountStatus = (typeof STOCK_COUNT_STATUS_VALUES)[number];

export const STOCK_COUNT_SCOPE_VALUES = ["full", "cycle"] as const;
export type StockCountScope = (typeof STOCK_COUNT_SCOPE_VALUES)[number];

@Schema({ _id: true })
export class StockCountLine {
  @Prop({ type: Types.ObjectId, ref: "Variant", required: true })
  variantId!: Types.ObjectId;

  @Prop({ type: Number, required: true, min: 0 })
  expectedQty!: number;

  @Prop({ type: Number, default: 0 })
  countedQty!: number;

  @Prop({ type: Number, default: 0 })
  variance!: number;
}

export const StockCountLineSchema = SchemaFactory.createForClass(StockCountLine);

@Schema({ timestamps: true, collection: "stockcounts" })
export class StockCount {
  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ type: String, enum: STOCK_COUNT_SCOPE_VALUES, required: true })
  scope!: StockCountScope;

  @Prop({
    type: {
      categoryTag: { type: String, default: null },
      variantIds: { type: [Types.ObjectId], default: [] },
    },
    default: null,
  })
  cycleFilter!: { categoryTag: string | null; variantIds: Types.ObjectId[] } | null;

  @Prop({ type: [StockCountLineSchema], default: [] })
  lines!: StockCountLine[];

  @Prop({
    type: String,
    enum: STOCK_COUNT_STATUS_VALUES,
    default: "draft",
    index: true,
  })
  status!: StockCountStatus;

  @Prop({ type: Types.ObjectId, ref: "User", default: null })
  approvedBy!: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  approvedAt!: Date | null;

  @Prop({ type: String, default: null })
  notes!: string | null;
}

export const StockCountSchema = SchemaFactory.createForClass(StockCount);
// No DELETE endpoint (Requirement 2.6)
