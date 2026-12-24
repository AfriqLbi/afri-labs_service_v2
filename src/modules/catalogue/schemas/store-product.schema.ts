import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Schema as MongooseSchema, Types } from "mongoose";

export type StoreProductDocument = StoreProduct & Document;

@Schema({ timestamps: true, collection: "storeproducts" })
export class StoreProduct {
  @Prop({
    type: Types.ObjectId,
    ref: "MasterProduct",
    required: true,
    index: true,
  })
  masterProductId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Store", required: true, index: true })
  storeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: "Country", required: true, index: true })
  countryId!: Types.ObjectId;

  @Prop({ required: true })
  name!: string;

  /** Phase 4: URL slug for storefront product pages (Requirement 51.1). */
  @Prop({ type: String, default: null })
  slug!: string | null;

  @Prop()
  description?: string;

  @Prop({ type: [String], default: [] })
  images!: string[];

  @Prop({ type: Boolean, default: true, index: true })
  isActive!: boolean;

  @Prop({ type: Number, default: 0 })
  position!: number;

  @Prop({ type: MongooseSchema.Types.Mixed })
  metadata?: Record<string, unknown>;
}

export const StoreProductSchema = SchemaFactory.createForClass(StoreProduct);

// Sparse unique slug per store — only enforced where a slug is present
StoreProductSchema.index(
  { storeId: 1, slug: 1 },
  { unique: true, sparse: true },
);

// Text index for storefront product search (name + description)
StoreProductSchema.index(
  { name: "text", description: "text" },
  { weights: { name: 10, description: 1 } },
);
