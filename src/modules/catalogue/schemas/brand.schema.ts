import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document } from "mongoose";

export type BrandDocument = Brand & Document;

/** Storefront brand taxonomy used by the admin product form. */
@Schema({ timestamps: true, collection: "brands" })
export class Brand {
  @Prop({ required: true, unique: true })
  name!: string;

  @Prop({ required: true, unique: true, lowercase: true })
  slug!: string;

  @Prop({ type: String, default: null })
  logoUrl!: string | null;
}

export const BrandSchema = SchemaFactory.createForClass(Brand);
