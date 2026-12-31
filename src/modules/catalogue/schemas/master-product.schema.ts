import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Types } from "mongoose";

export type MasterProductDocument = MasterProduct & Document;

export type StockMode = "ready_stock" | "made_to_order" | "hybrid";

@Schema({ timestamps: true, collection: "masterproducts" })
export class MasterProduct {
  @Prop({ type: Types.ObjectId, ref: "Company", required: true, index: true })
  companyId!: Types.ObjectId;

  @Prop({ required: true })
  name!: string;

  @Prop()
  description?: string;

  @Prop()
  category?: string;

  @Prop({ type: [String], index: true, default: [] })
  categories!: string[];

  @Prop({
    type: String,
    enum: ["men", "women", "unisex"],
    default: null,
    index: true,
  })
  gender!: string | null;

  @Prop({ type: [String], index: true, default: [] })
  tags!: string[];

  @Prop({
    type: String,
    enum: ["ready_stock", "made_to_order", "hybrid"],
  })
  stockMode?: StockMode;
}

export const MasterProductSchema = SchemaFactory.createForClass(MasterProduct);
