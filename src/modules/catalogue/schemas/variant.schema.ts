import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type VariantDocument = Variant & Document;

@Schema({ timestamps: true, collection: "variants" })
export class Variant {
  @Prop({
    type: Types.ObjectId,
    ref: "StoreProduct",
    required: true,
    index: true,
  })
  storeProductId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ required: true })
  sku!: string;

  @Prop({ type: Map, of: String })
  attributes?: Map<string, string>;

  @Prop({ type: Boolean, default: true, index: true })
  isActive!: boolean;

  /** Variant weight in grams (non-negative integer). Used for shipping fee calculation. */
  @Prop({ type: Number, default: null, min: 0 })
  weightGrams!: number | null;
}

export const VariantSchema = SchemaFactory.createForClass(Variant);

// Unique compound index enforcing SKU uniqueness per store
VariantSchema.index({ storeId: 1, sku: 1 }, { unique: true });
